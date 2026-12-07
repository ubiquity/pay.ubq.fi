import type { Database, Enums, Tables, TablesInsert, TablesUpdate } from "../src/database.types.ts";
import type { PermitData, PermitRow } from "../src/types.ts";

type Equal<Left, Right> = (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right ? 1 : 2 ? true : false;
type Expect<Value extends true> = Value;
type PublicTables = Database["public"]["Tables"];

// Check both helper forms for every table, not just the permit table.
export type TableHelperContracts = [
  Expect<Equal<{ [Name in keyof PublicTables]: Tables<Name> }, { [Name in keyof PublicTables]: PublicTables[Name]["Row"] }>>,
  Expect<Equal<{ [Name in keyof PublicTables]: TablesInsert<Name> }, { [Name in keyof PublicTables]: PublicTables[Name]["Insert"] }>>,
  Expect<Equal<{ [Name in keyof PublicTables]: TablesUpdate<Name> }, { [Name in keyof PublicTables]: PublicTables[Name]["Update"] }>>,
  Expect<Equal<{ [Name in keyof PublicTables]: Tables<{ schema: "public" }, Name> }, { [Name in keyof PublicTables]: Tables<Name> }>>,
  Expect<Equal<{ [Name in keyof PublicTables]: TablesInsert<{ schema: "public" }, Name> }, { [Name in keyof PublicTables]: TablesInsert<Name> }>>,
  Expect<Equal<{ [Name in keyof PublicTables]: TablesUpdate<{ schema: "public" }, Name> }, { [Name in keyof PublicTables]: TablesUpdate<Name> }>>,
  Expect<Equal<Tables<"issues_view">, Database["public"]["Views"]["issues_view"]["Row"]>>,
  Expect<Equal<Tables<{ schema: "public" }, "issues_view">, Tables<"issues_view">>>,
  Expect<Equal<Enums<"github_node_type">, Database["public"]["Enums"]["github_node_type"]>>,
  Expect<Equal<Enums<{ schema: "public" }, "github_node_type">, Enums<"github_node_type">>>,
  Expect<Equal<Tables<"permits">["invalidation"], string | null>>,
  Expect<Equal<TablesUpdate<"permits">["invalidation"], string | null | undefined>>,
];

export type PermitProjectionContracts = [
  Expect<Equal<PermitRow["token"], Pick<Tables<"tokens">, "address" | "network"> | null>>,
  Expect<Equal<PermitRow["partner"], { wallet: Pick<Tables<"wallets">, "address"> | null } | null>>,
  Expect<Equal<PermitRow["location"], Pick<Tables<"locations">, "node_url"> | null>>,
  Expect<Equal<PermitRow["users"], { wallets: Pick<Tables<"wallets">, "address"> }>>,
  Expect<Equal<PermitData["nonce"], Tables<"permits">["nonce"]>>,
  Expect<Equal<PermitData["token_id"], Tables<"permits">["token_id"] | undefined>>,
  Expect<Equal<PermitData["amount"], bigint>>,
];

// Generated defaults must remain optional on inserts and updates.
export const permitInsert = {
  amount: "100",
  beneficiary_id: 1,
  deadline: "2000000000",
  nonce: "0",
  signature: "0x01",
} satisfies TablesInsert<"permits">;

export const permitUpdate = {
  transaction: null,
  invalidation: null,
  partner_id: null,
  token_id: null,
} satisfies TablesUpdate<"permits">;

// Invalid database operations must fail compilation rather than widen to any.
// @ts-expect-error Unknown tables cannot be queried.
export type UnknownTable = Tables<"not_a_table">;
// @ts-expect-error Unknown schemas cannot be queried.
export type UnknownSchema = Tables<{ schema: "not_a_schema" }, "permits">;
// @ts-expect-error Views cannot be inserted through table helpers.
export type ViewInsert = TablesInsert<"issues_view">;
// @ts-expect-error Views cannot be updated through table helpers.
export type ViewUpdate = TablesUpdate<"issues_view">;
// @ts-expect-error Unknown enums cannot be queried.
export type UnknownEnum = Enums<"not_an_enum">;
// @ts-expect-error Inserts require the non-default permit columns.
export const incompletePermit: TablesInsert<"permits"> = { signature: "0x01" };
// @ts-expect-error Database amounts are strings, not frontend bigints.
export const invalidAmount: TablesUpdate<"permits"> = { amount: 1n };
// @ts-expect-error A transaction is a nullable string, not a number.
export const invalidTransaction: TablesUpdate<"permits"> = { transaction: 1 };
// @ts-expect-error Columns that are not selected are not available on token joins.
export type UnselectedTokenId = NonNullable<PermitRow["token"]>["id"];
// @ts-expect-error Columns that are not selected are not available on partner joins.
export type UnselectedPartnerId = NonNullable<PermitRow["partner"]>["id"];
