"use client";

import { type ReactNode, useMemo, useRef } from "react";
import type { AssistantClient } from "./types/client";
import { useAuiState } from "./useAuiState";
import { useAui } from "./useAui";

export const useGetItemAccessor = <T,>(
  getItemState: (aui: AssistantClient) => T,
) => {
  const aui = useAui();

  // Track access without snapshotting the initial item state before getItem is
  // called, so unaccessed rows do not pin their first-render state forever.
  // Comparing against the last read value keeps useSyncExternalStore's
  // post-commit tearing check from scheduling an extra render on first access.
  const accessedRef = useRef(false);
  const lastValueRef = useRef<T | undefined>(undefined);
  const versionRef = useRef(0);

  const version = useAuiState(() => {
    if (!accessedRef.current) return versionRef.current;
    const next = getItemState(aui);
    if (!Object.is(next, lastValueRef.current)) {
      lastValueRef.current = next;
      versionRef.current += 1;
    }
    return versionRef.current;
  });

  return () => {
    const value = getItemState(aui);
    accessedRef.current = true;
    lastValueRef.current = value;
    versionRef.current = version;
    return value;
  };
};

const EMPTY_OBJECT = Object.freeze({});

/**
 * Component that sets up a lazy item accessor and memoizes propless children.
 *
 * For the common pattern where children returns a component without props
 * (e.g. `<Foo />`), the output is memoized and not re-created on parent re-renders.
 *
 * @example
 * ```tsx
 * <RenderChildrenWithAccessor
 *   getItemState={(aui) => aui.fooList().foo({ index }).getState()}
 * >
 *   {() => <Foo />}
 * </RenderChildrenWithAccessor>
 * ```
 */
export function RenderChildrenWithAccessor<T>({
  getItemState,
  children,
}: {
  getItemState: (aui: AssistantClient) => T;
  children: (getItem: () => T) => ReactNode;
}): ReactNode {
  const getItem = useGetItemAccessor(getItemState);
  return useMemoizedProplessComponent(children(getItem));
}

const useMemoizedProplessComponent = (node: ReactNode) => {
  const el =
    typeof node === "object" && node != null && "type" in node ? node : null;
  const resultType = el?.type;
  const resultKey = el?.key;
  const resultProps =
    typeof el?.props === "object" &&
    el.props != null &&
    Object.entries(el.props).length === 0
      ? EMPTY_OBJECT
      : el?.props;

  return (
    // oxlint-disable-next-line react/exhaustive-deps -- memo over decomposed fields so we don't bust on a fresh `el` object each render
    useMemo(() => el, [resultType, resultKey, resultProps]) ?? node
  );
};
