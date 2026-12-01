import type { DerivableClient } from "@ecospec/defjs";
import type { useClient } from "./index";

type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Expect<T extends true> = T;

export type ClientAccessContract = [
  Expect<
    Equal<Parameters<typeof useClient>, [overrideClient?: DerivableClient]>
  >,
  Expect<Equal<ReturnType<typeof useClient>, DerivableClient>>,
];
