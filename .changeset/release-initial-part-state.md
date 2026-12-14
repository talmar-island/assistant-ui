---
"@assistant-ui/core": patch
"@assistant-ui/store": patch
---

Release superseded message, part, and selector snapshots across multi-step tool turns instead of retaining initial render state in `MessagePartRuntimeImpl`, `getMessagePartState`, `ThreadClient`, `MessageClient`, `RenderChildrenWithAccessor`, and `useTrackedSyncExternalStore`.
