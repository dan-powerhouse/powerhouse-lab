// Vocabulário do registro de entidades.

export const KINDS = ["person", "agent", "machine", "object", "app", "workflow"] as const;
export type Kind = (typeof KINDS)[number];

export const STATUSES = ["draft", "pending", "active", "suspended", "archived"] as const;

/** Prefixo do id de cada tipo de entidade. */
export const PREFIX: Record<Kind, string> = {
  person: "per", agent: "agt", machine: "mch", object: "obj", app: "app", workflow: "wf",
};

export const PREDICATE_RE = /^[a-z][a-z0-9_]{0,63}$/;

export type EntityInput = {
  id?: string;
  kind?: Kind;
  slug?: string | null;
  name?: string;
  status?: string;
  owner_id?: string | null;
  data?: Record<string, unknown>;
};

export type IdentityEvent = { id: string; email: string | null; name: string | null; event: "created" | "updated" | "deleted" };
