---
"@assistant-ui/core": patch
"@assistant-ui/store": patch
---

release earlier message snapshots while a message stays mounted, so memory no longer grows quadratically over a turn with many tool calls.
