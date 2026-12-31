import { describe, expect, it } from "vitest";
import {
  act,
  createElement,
  StrictMode,
  useState,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import type { ThreadMessageLike } from "@assistant-ui/core";
import {
  AssistantRuntimeProvider,
  MessagePrimitiveParts,
  ThreadPrimitiveMessages,
  useExternalMessageConverter,
  useExternalStoreRuntime,
} from "@assistant-ui/core/react";
import type { AssistantRuntime } from "@assistant-ui/core";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Msg = { id: string; role: "user" | "assistant"; text: string };

const convertMessage = (m: Msg): ThreadMessageLike => ({
  id: m.id,
  role: m.role,
  content: [{ type: "text", text: m.text }],
});

const Text = ({ text }: { text: string }) => createElement("span", null, text);
const Message = () =>
  createElement(MessagePrimitiveParts, { components: { Text } });
const COMPONENTS = { Message };

const seed = (n: number): Msg[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 ? "assistant" : "user",
    text: `message ${i}`,
  }));

const onNew = async () => {};

const createRenderer = (root: ReturnType<typeof createRoot>) => {
  const current: { element: ReactNode } = { element: null };
  const commit = () => root.render(current.element);
  return async (element: ReactNode) => {
    current.element = element;
    await act(commit);
  };
};

// WeakRef targets survive the job that dereferenced them and a stale stack
// slot can keep one alive through a collection, so collect in bounded rounds
// until the refs clear; a real retention still fails after the last round.
const collectUntilCleared = async (refs: WeakRef<object>[]) => {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (!gc)
    throw new Error("run vitest with --expose-gc (see vitest.config.ts)");
  for (let round = 0; round < 10; round++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
    if (refs.every((ref) => ref.deref() === undefined)) return;
  }
};

describe("retention", () => {
  it("releases replaced external messages while their runtime stays mounted and usable", async () => {
    const refs: WeakRef<object>[] = [];
    let runtime: AssistantRuntime | undefined;
    const App = ({
      messages,
      threadId,
    }: {
      messages: Msg[];
      threadId: string;
    }) => {
      runtime = useExternalStoreRuntime({
        messages,
        convertMessage,
        onNew,
        adapters: { threadList: { threadId } },
      });
      return (
        <AssistantRuntimeProvider runtime={runtime}>
          {null}
        </AssistantRuntimeProvider>
      );
    };
    const root = createRoot(document.createElement("div"));
    const renderRoot = createRenderer(root);
    const render = async (id: string, empty = false) => {
      const message: Msg = {
        id,
        role: "assistant",
        text: `${id}:${"body ".repeat(52_000)}`,
      };
      if (id === "initial") {
        refs.push(new WeakRef(message), new WeakRef({ unrooted: true }));
      }
      await renderRoot(
        <StrictMode>
          <App messages={empty ? [] : [message]} threadId={id} />
        </StrictMode>,
      );
    };
    try {
      await render("initial");
      await render("later");
      expect(runtime!.thread.getState().messages[0]!.content).toEqual([
        { type: "text", text: `later:${"body ".repeat(52_000)}` },
      ]);
      for (let i = 0; i < 6; i++) await render(`empty-${i}`, true);
      expect(runtime!.thread.getState().messages).toEqual([]);
      await collectUntilCleared(refs);
      expect(refs.map((ref) => ref.deref() === undefined)).toEqual([
        true,
        true,
      ]);
      await render("current");
      expect(runtime!.thread.getState().messages[0]!.content).toEqual([
        { type: "text", text: `current:${"body ".repeat(52_000)}` },
      ]);
    } finally {
      act(() => root.unmount());
      runtime = undefined;
    }
  });

  it("releases the runtime, its messages, and the external messages after unmount", async () => {
    const refs: WeakRef<object>[] = [];
    const App = () => {
      const [messages] = useState<Msg[]>(() => seed(100));
      const runtime = useExternalStoreRuntime<Msg>({
        messages,
        convertMessage,
        onNew: async () => {},
      });
      if (refs.length === 0) {
        refs.push(new WeakRef(runtime), new WeakRef(messages[0]!));
        refs.push(new WeakRef(runtime.thread.getState().messages[0]!));
      }
      return (
        <AssistantRuntimeProvider runtime={runtime}>
          <ThreadPrimitiveMessages components={COMPONENTS} />
        </AssistantRuntimeProvider>
      );
    };
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(App)));
    expect(refs.map((ref) => ref.deref() !== undefined)).toEqual([
      true,
      true,
      true,
    ]);

    act(() => root.unmount());
    await collectUntilCleared(refs);

    expect(refs.map((ref) => ref.deref())).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("releases all intermediate external messages across a multi-step tool turn while parts stay mounted", async () => {
    type StepToolMessage = {
      id: string;
      step: number;
      parts: Array<
        | { kind: "text"; text: string }
        | {
            kind: "tool";
            toolCallId: string;
            toolName: string;
            args: { step: number; index: number };
            result: { output: string };
          }
      >;
    };

    const STEPS = 20;
    const convertStepMessage = (m: StepToolMessage): ThreadMessageLike => ({
      id: m.id,
      role: "assistant",
      content: m.parts.map((part) =>
        part.kind === "text"
          ? { type: "text" as const, text: part.text }
          : {
              type: "tool-call" as const,
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              args: part.args,
              argsText: JSON.stringify(part.args),
              result: part.result,
            },
      ),
    });

    const ToolFallback = ({ toolCallId }: { toolCallId: string }) =>
      createElement("span", { "data-tool-call": toolCallId }, toolCallId);
    const MultiToolMessage = () =>
      createElement(MessagePrimitiveParts, {
        components: { Text, tools: { Fallback: ToolFallback } },
      });
    const MULTI_TOOL_COMPONENTS = { Message: MultiToolMessage };

    const App = ({
      messages,
      isRunning,
    }: {
      messages: StepToolMessage[];
      isRunning: boolean;
    }) => {
      const converted = useExternalMessageConverter({
        callback: convertStepMessage,
        messages,
        isRunning,
      });
      const runtime = useExternalStoreRuntime({
        messages: converted,
        isRunning,
        onNew,
      });
      return (
        <AssistantRuntimeProvider runtime={runtime}>
          <ThreadPrimitiveMessages components={MULTI_TOOL_COMPONENTS} />
        </AssistantRuntimeProvider>
      );
    };

    const container = document.createElement("div");
    const root = createRoot(container);
    const renderRoot = createRenderer(root);
    const intermediateMessageRefs: WeakRef<object>[] = [];
    const intermediateResultRefs: Array<{
      step: number;
      index: number;
      ref: WeakRef<object>;
    }> = [];

    const renderStep = async (step: number) => {
      const message: StepToolMessage = {
        id: "assistant-multi-step",
        step,
        parts: Array.from({ length: step + 1 }, (_, i) => {
          const result = { output: `step-${step}-tool-${i}` };
          // React's double-buffered alternate fiber legitimately holds props
          // from the single immediately preceding commit (STEPS - 2).
          if (step < STEPS - 2) {
            intermediateResultRefs.push({
              step,
              index: i,
              ref: new WeakRef(result),
            });
          }
          return [
            { kind: "text" as const, text: `Step ${i}` },
            {
              kind: "tool" as const,
              toolCallId: `call-${i}`,
              toolName: "search",
              args: { step, index: i },
              result,
            },
          ];
        }).flat(),
      };
      if (step < STEPS - 1) {
        intermediateMessageRefs.push(new WeakRef(message));
      }
      await renderRoot(
        <App messages={[message]} isRunning={step < STEPS - 1} />,
      );
    };

    try {
      for (let step = 0; step < STEPS; step++) {
        await renderStep(step);
      }

      expect(container.querySelectorAll("[data-tool-call]")).toHaveLength(
        STEPS,
      );

      await collectUntilCleared([
        ...intermediateMessageRefs,
        ...intermediateResultRefs.map((entry) => entry.ref),
      ]);
      const survivingSteps = intermediateMessageRefs
        .map((ref, idx) => (ref.deref() !== undefined ? idx : -1))
        .filter((idx) => idx !== -1);
      expect(survivingSteps).toEqual([]);
      const survivingResults = intermediateResultRefs
        .filter((entry) => entry.ref.deref() !== undefined)
        .map(({ step, index }) => `${step}:${index}`);
      expect(survivingResults).toEqual([]);
    } finally {
      act(() => root.unmount());
    }
  });
});
