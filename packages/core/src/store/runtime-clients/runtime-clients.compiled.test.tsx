// @vitest-environment jsdom

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { act, cleanup, render } from "@testing-library/react";
import { flushTapSync } from "@assistant-ui/tap";
import {
  AuiConfig,
  AuiProvider,
  type AssistantClient,
} from "@assistant-ui/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantRuntimeImpl } from "../../runtime/api/assistant-runtime";
import type {
  AttachmentRuntime,
  AttachmentState,
} from "../../runtime/api/attachment-runtime";
import type {
  MessagePartRuntime,
  MessagePartState,
} from "../../runtime/api/message-part-runtime";
import type { ThreadListItemRuntime } from "../../runtime/api/thread-list-item-runtime";
import {
  convertExternalMessages,
  createExternalMessageConversionCache,
} from "../../runtime/utils/external-message-conversion";
import { getExternalStoreMessages } from "../../runtime/utils/external-store-message";
import type { ThreadMessageLike } from "../../runtime/utils/thread-message-like";
import type { ExternalStoreAdapter } from "../../runtimes/external-store/external-store-adapter";
import { ExternalStoreRuntimeCore } from "../../runtimes/external-store/external-store-runtime-core";
import { AttachmentRuntimeClient } from "./attachment-runtime-client";
import { MessagePartClient } from "./message-part-runtime-client";
import { MessageClient } from "./message-runtime-client";
import { ThreadListItemClient } from "./thread-list-item-runtime-client";
import { ThreadClient } from "./thread-runtime-client";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

const collectUntilCleared = async (
  refOrRefs: WeakRef<object> | readonly WeakRef<object>[],
) => {
  const refs = Array.isArray(refOrRefs) ? refOrRefs : [refOrRefs];
  for (let round = 0; round < 10; round++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    gc();
    if (refs.every((ref) => ref.deref() === undefined)) return;
  }
};

const mountConfig = (config: ReturnType<typeof AuiConfig>) => {
  const captured: { current: AssistantClient | null } = { current: null };
  const App = () => (
    <AuiProvider
      config={config}
      ref={(client: AssistantClient | null) => {
        captured.current = client;
      }}
    >
      {null}
    </AuiProvider>
  );

  act(() => {
    render(<App />);
  });
  if (!captured.current) throw new Error("Expected the client to mount.");
  return captured.current;
};

describe("compiled runtime clients", () => {
  afterEach(() => {
    cleanup();
  });

  it("MessagePartClient releases the first render's state after a subsequent update", async () => {
    const makeState = (result: string): MessagePartState => ({
      type: "tool-call",
      toolCallId: "call-1",
      toolName: "weather",
      args: {},
      argsText: "{}",
      result,
      status: { type: "complete" },
    });

    const mount = () => {
      const listeners = new Set<() => void>();
      let currentState = makeState("first");
      const firstRef = new WeakRef(currentState);
      const addToolResult = vi.fn();
      const runtime: MessagePartRuntime = {
        path: {
          ref: "threads.main.messages[0].content[0]",
          threadSelector: { type: "main" },
          messageSelector: { type: "index", index: 0 },
          messagePartSelector: { type: "index", index: 0 },
        },
        getState: () => currentState,
        subscribe: (cb) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        addToolResult,
        resumeToolCall: () => {},
        respondToToolApproval: async () => {},
      };
      const client = mountConfig(
        AuiConfig({ part: MessagePartClient({ runtime }) }),
      );
      const setState = (next: MessagePartState) => {
        act(() => {
          flushTapSync(() => {
            currentState = next;
            for (const listener of listeners) listener();
          });
        });
      };
      return { client, firstRef, addToolResult, setState };
    };

    const { client, firstRef, addToolResult, setState } = mount();
    expect(client.part().getState()).toMatchObject({ result: "first" });

    const nextState = makeState("second");
    setState(nextState);
    expect(client.part().getState()).toBe(nextState);

    client.part().addToolResult({ result: "ok" });
    expect(addToolResult).toHaveBeenCalledWith({ result: "ok" });

    await collectUntilCleared(firstRef);
    expect(firstRef.deref()).toBeUndefined();
  });

  it("AttachmentRuntimeClient releases the first render's state after a subsequent update", async () => {
    const makeState = (name: string): AttachmentState => ({
      id: "att-1",
      type: "file",
      name,
      contentType: "text/plain",
      status: { type: "complete" },
      content: [],
      source: "message",
    });

    const mount = () => {
      const listeners = new Set<() => void>();
      let currentState = makeState("first.txt");
      const firstRef = new WeakRef(currentState);
      const runtime = {
        getState: () => currentState,
        subscribe: (cb: () => void) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        remove: async () => {},
      } as unknown as AttachmentRuntime;
      const client = mountConfig(
        AuiConfig({ attachment: AttachmentRuntimeClient({ runtime }) }),
      );
      const setState = (next: AttachmentState) => {
        act(() => {
          flushTapSync(() => {
            currentState = next;
            for (const listener of listeners) listener();
          });
        });
      };
      return { client, firstRef, setState };
    };

    const { client, firstRef, setState } = mount();
    expect(client.attachment().getState()).toMatchObject({ name: "first.txt" });

    const nextState = makeState("second.txt");
    setState(nextState);
    expect(client.attachment().getState()).toBe(nextState);

    await collectUntilCleared(firstRef);
    expect(firstRef.deref()).toBeUndefined();
  });

  it("ThreadListItemClient releases the first render's state after a subsequent update", async () => {
    type ThreadListItemState = ReturnType<ThreadListItemRuntime["getState"]>;
    const makeState = (title: string): ThreadListItemState => ({
      id: "thread-1",
      remoteId: undefined,
      externalId: undefined,
      title,
      status: "regular",
      isMain: false,
      isRunning: false,
      isMounted: false,
    });

    const mount = () => {
      const listeners = new Set<() => void>();
      let currentState = makeState("first");
      const firstRef = new WeakRef(currentState);
      const runtime = {
        getState: () => currentState,
        subscribe: (cb: () => void) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
        switchTo: async () => {},
        rename: async () => {},
        updateCustom: async () => {},
        archive: async () => {},
        unarchive: async () => {},
        delete: async () => {},
        generateTitle: async () => {},
        initialize: async () => ({ remoteId: "r", externalId: undefined }),
        unmount: () => {},
      } as unknown as ThreadListItemRuntime;
      const client = mountConfig(
        AuiConfig({ threadListItem: ThreadListItemClient({ runtime }) }),
      );
      const setState = (next: ThreadListItemState) => {
        act(() => {
          flushTapSync(() => {
            currentState = next;
            for (const listener of listeners) listener();
          });
        });
      };
      return { client, firstRef, setState };
    };

    const { client, firstRef, setState } = mount();
    expect(client.threadListItem().getState()).toMatchObject({
      title: "first",
    });

    const nextState = makeState("second");
    setState(nextState);
    expect(client.threadListItem().getState()).toBe(nextState);

    await collectUntilCleared(firstRef);
    expect(firstRef.deref()).toBeUndefined();
  });

  it("MessageClient releases the first render's state after a subsequent update", async () => {
    const makeAdapter = (
      text: string,
    ): ExternalStoreAdapter<ThreadMessageLike> => ({
      messages: [
        {
          id: "m1",
          role: "assistant",
          content: [{ type: "text", text }],
        },
      ],
      convertMessage: (m) => m,
      onNew: async () => {},
    });

    const mount = () => {
      const core = new ExternalStoreRuntimeCore(makeAdapter("first"));
      const runtime = new AssistantRuntimeImpl(core);
      const client = mountConfig(
        AuiConfig({
          message: MessageClient({
            runtime: runtime.thread.getMessageByIndex(0),
            threadId: "thread-1",
            threadIdRef: { current: "thread-1" },
          }),
        }),
      );
      const firstRef = new WeakRef(client.message().getState());
      const update = (text: string) => {
        act(() => {
          flushTapSync(() => core.setAdapter(makeAdapter(text)));
        });
      };
      return { client, firstRef, update };
    };

    const { client, firstRef, update } = mount();
    expect(client.message().getState().content).toEqual([
      { type: "text", text: "first" },
    ]);

    update("second");
    expect(client.message().getState().content).toEqual([
      { type: "text", text: "second" },
    ]);

    await collectUntilCleared(firstRef);
    expect(firstRef.deref()).toBeUndefined();
  });

  it("ThreadClient releases the first render's state after a subsequent update", async () => {
    const makeAdapter = (
      text: string,
    ): ExternalStoreAdapter<ThreadMessageLike> => ({
      messages: [
        {
          id: "m1",
          role: "assistant",
          content: [{ type: "text", text }],
        },
      ],
      convertMessage: (m) => m,
      onNew: async () => {},
    });

    const mount = () => {
      const core = new ExternalStoreRuntimeCore(makeAdapter("first"));
      const runtime = new AssistantRuntimeImpl(core);
      const client = mountConfig(
        AuiConfig({
          thread: ThreadClient({ runtime: runtime.thread }),
        }),
      );
      const firstStateRef = new WeakRef(client.thread().getState());
      const firstMessageRef = new WeakRef(
        client.thread().getState().messages[0]!,
      );
      const update = (text: string) => {
        act(() => {
          flushTapSync(() => core.setAdapter(makeAdapter(text)));
        });
      };
      return { client, firstStateRef, firstMessageRef, update };
    };

    const { client, firstStateRef, firstMessageRef, update } = mount();
    expect(client.thread().getState().messages[0]!.content).toEqual([
      { type: "text", text: "first" },
    ]);

    update("second");
    expect(client.thread().getState().messages[0]!.content).toEqual([
      { type: "text", text: "second" },
    ]);

    await collectUntilCleared([firstStateRef, firstMessageRef]);
    expect(firstStateRef.deref()).toBeUndefined();
    expect(firstMessageRef.deref()).toBeUndefined();
  });

  it("releases all intermediate snapshots across a multi-step tool turn with cloned parts", async () => {
    type ExternalToolMessage = {
      id: string;
      step: number;
      tools: Array<{
        toolCallId: string;
        toolName: string;
        args: { step: number; index: number };
        result: { output: string };
      }>;
    };

    const STEPS = 20;
    const cache = createExternalMessageConversionCache<ExternalToolMessage>();
    const callback = (m: ExternalToolMessage): ThreadMessageLike => ({
      id: m.id,
      role: "assistant",
      content: m.tools.map((t) => ({
        type: "tool-call" as const,
        toolCallId: t.toolCallId,
        toolName: t.toolName,
        args: t.args,
        argsText: JSON.stringify(t.args),
        result: t.result,
      })),
    });

    const buildStepMessage = (step: number): ExternalToolMessage => ({
      id: "assistant-1",
      step,
      tools: Array.from({ length: step + 1 }, (_, i) => ({
        toolCallId: `call-${i}`,
        toolName: "search",
        args: { step, index: i },
        result: { output: `step-${step}-tool-${i}` },
      })),
    });

    const run = () => {
      const externalRefs: WeakRef<object>[] = [];
      const threadMessageRefs: WeakRef<object>[] = [];
      const partStateRefs: WeakRef<object>[] = [];

      const convert = (step: number) => {
        const externalMsg = buildStepMessage(step);
        const converted = convertExternalMessages(
          [externalMsg],
          callback,
          step < STEPS - 1,
          {},
          undefined,
          cache,
        );
        return { externalMsg, converted };
      };

      const step0 = convert(0);
      const core = new ExternalStoreRuntimeCore({
        messages: step0.converted,
        isRunning: true,
        onNew: async () => {},
      });
      const runtime = new AssistantRuntimeImpl(core);
      const client = mountConfig(
        AuiConfig({
          thread: ThreadClient({ runtime: runtime.thread }),
        }),
      );

      externalRefs.push(new WeakRef(step0.externalMsg));
      threadMessageRefs.push(new WeakRef(step0.converted[0]!));
      partStateRefs.push(
        new WeakRef(
          client.thread().message({ index: 0 }).part({ index: 0 }).getState(),
        ),
      );

      for (let step = 1; step < STEPS; step++) {
        const { externalMsg, converted } = convert(step);
        act(() => {
          flushTapSync(() =>
            core.setAdapter({
              messages: converted,
              isRunning: step < STEPS - 1,
              onNew: async () => {},
            }),
          );
        });

        const message = client.thread().message({ index: 0 });
        for (let i = 0; i <= step; i++) {
          const partState = message.part({ index: i }).getState();
          if (step < STEPS - 1) {
            partStateRefs.push(new WeakRef(partState));
          }
        }

        if (step < STEPS - 1) {
          externalRefs.push(new WeakRef(externalMsg));
          threadMessageRefs.push(new WeakRef(converted[0]!));
        }
      }

      return { client, externalRefs, threadMessageRefs, partStateRefs };
    };

    const { client, externalRefs, threadMessageRefs, partStateRefs } = run();

    await collectUntilCleared([
      ...externalRefs,
      ...threadMessageRefs,
      ...partStateRefs,
    ]);

    expect(
      externalRefs.filter((ref) => ref.deref() !== undefined),
    ).toHaveLength(0);
    expect(
      threadMessageRefs.filter((ref) => ref.deref() !== undefined),
    ).toHaveLength(0);
    expect(
      partStateRefs.filter((ref) => ref.deref() !== undefined),
    ).toHaveLength(0);

    const finalMessage = client.thread().message({ index: 0 });
    expect(finalMessage.getState().content).toHaveLength(STEPS);
    const firstPartState = finalMessage.part({ index: 0 }).getState();
    const externalSources = getExternalStoreMessages<{ step: number }>(
      firstPartState,
    );
    expect(externalSources).toHaveLength(1);
    expect(externalSources[0]!.step).toBe(STEPS - 1);
  });

  it("releases all intermediate external messages when earlier parts stay shallow-equal across steps", async () => {
    type ExternalMixedMessage = {
      id: string;
      step: number;
      items: Array<
        | { kind: "text"; text: string }
        | {
            kind: "tool";
            toolCallId: string;
            toolName: string;
            args: { index: number };
            result: { output: string };
          }
      >;
    };

    const STEPS = 20;
    const cache = createExternalMessageConversionCache<ExternalMixedMessage>();
    const callback = (m: ExternalMixedMessage): ThreadMessageLike => ({
      id: m.id,
      role: "assistant",
      content: m.items.map((item) =>
        item.kind === "text"
          ? { type: "text" as const, text: item.text }
          : {
              type: "tool-call" as const,
              toolCallId: item.toolCallId,
              toolName: item.toolName,
              args: item.args,
              argsText: JSON.stringify(item.args),
              result: item.result,
            },
      ),
    });

    const sharedItems: ExternalMixedMessage["items"] = [];
    const buildStepMessage = (step: number): ExternalMixedMessage => {
      sharedItems.push(
        { kind: "text", text: `Thinking before tool ${step}` },
        {
          kind: "tool",
          toolCallId: `call-${step}`,
          toolName: "lookup",
          args: { index: step },
          result: { output: `result-${step}` },
        },
      );
      return {
        id: "assistant-mixed",
        step,
        items: [...sharedItems],
      };
    };

    const run = () => {
      const externalRefs: WeakRef<object>[] = [];

      const convert = (step: number) => {
        const externalMsg = buildStepMessage(step);
        const converted = convertExternalMessages(
          [externalMsg],
          callback,
          step < STEPS - 1,
          {},
          undefined,
          cache,
        );
        return { externalMsg, converted };
      };

      const step0 = convert(0);
      const core = new ExternalStoreRuntimeCore({
        messages: step0.converted,
        isRunning: true,
        onNew: async () => {},
      });
      const runtime = new AssistantRuntimeImpl(core);
      const client = mountConfig(
        AuiConfig({
          thread: ThreadClient({ runtime: runtime.thread }),
        }),
      );

      externalRefs.push(new WeakRef(step0.externalMsg));
      const initialMsg = client.thread().message({ index: 0 });
      initialMsg.part({ index: 0 }).getState();
      initialMsg.part({ index: 1 }).getState();

      for (let step = 1; step < STEPS; step++) {
        const { externalMsg, converted } = convert(step);
        act(() => {
          flushTapSync(() =>
            core.setAdapter({
              messages: converted,
              isRunning: step < STEPS - 1,
              onNew: async () => {},
            }),
          );
        });

        const message = client.thread().message({ index: 0 });
        for (let i = 0; i < (step + 1) * 2; i++) {
          message.part({ index: i }).getState();
        }

        if (step < STEPS - 1) {
          externalRefs.push(new WeakRef(externalMsg));
        }
      }

      return { client, externalRefs };
    };

    const { client, externalRefs } = run();

    await collectUntilCleared(externalRefs);
    expect(
      externalRefs.filter((ref) => ref.deref() !== undefined),
    ).toHaveLength(0);

    const finalMessage = client.thread().message({ index: 0 });
    expect(finalMessage.getState().content).toHaveLength(STEPS * 2);
    const firstTextPart = finalMessage.part({ index: 0 }).getState();
    const firstToolPart = finalMessage.part({ index: 1 }).getState();
    expect(
      getExternalStoreMessages<{ step: number }>(firstTextPart)[0]!.step,
    ).toBe(STEPS - 1);
    expect(
      getExternalStoreMessages<{ step: number }>(firstToolPart)[0]!.step,
    ).toBe(STEPS - 1);
  });
});
