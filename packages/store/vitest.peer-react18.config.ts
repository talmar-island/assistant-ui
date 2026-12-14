import { react18 } from "@assistant-ui/x-react18/vitest";
import { defineConfig } from "vitest/config";

const base = react18();

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    execArgv: [...(base.test?.execArgv ?? []), "--expose-gc"],
  },
});
