import type { Env as LabEnv } from "../src/shared/util";

declare global {
  namespace Cloudflare {
    interface Env extends LabEnv {}
    interface GlobalProps {
      mainModule: typeof import("../src/index");
      durableNamespaces: "TenantDO";
    }
  }
}
