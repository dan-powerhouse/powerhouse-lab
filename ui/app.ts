// =====================================================================
// POWERHOUSE LAB · tela única (MCP Apps) para Claude e ChatGPT.
// Núcleo comum do padrão: sem ui.domain, sem CDN, sem window.openai.
// Todo dado chega por ontoolresult ou por tools/call (passando pelo host).
// =====================================================================
import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

import WORDMARK from "./brand/powerhouse-lab.svg";

type Any = Record<string, any>;
type Result = { isError?: boolean; structuredContent?: Any; content?: { type: string; text?: string }[] };

// ------------------------------------------------------------ mundos

type World = { label: string; plural: string; accent: string; glyph: string };
const G = (d: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

const WORLDS: Record<string, World> = {
  person: { label: "Pessoa", plural: "Pessoas", accent: "#D97757",
    glyph: G('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c.8-3.6 3.6-5.5 7-5.5s6.2 1.9 7 5.5"/>') },
  agent: { label: "Agente", plural: "Agentes", accent: "#8B6FE8",
    glyph: G('<path d="M11 3.5l1.7 4.8 4.8 1.7-4.8 1.7L11 16.5l-1.7-4.8L4.5 10l4.8-1.7z"/><path d="M18 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>') },
  machine: { label: "Máquina", plural: "Máquinas", accent: "#3D7FD9",
    glyph: G('<rect x="4" y="4.5" width="16" height="6" rx="1.5"/><rect x="4" y="13.5" width="16" height="6" rx="1.5"/><path d="M7.5 7.5h.01M7.5 16.5h.01M11 7.5h5M11 16.5h5"/>') },
  object: { label: "Objeto", plural: "Objetos", accent: "#C9922E",
    glyph: G('<path d="M12 3.5l7.5 4.25v8.5L12 20.5l-7.5-4.25v-8.5z"/><path d="M4.5 7.75L12 12l7.5-4.25M12 12v8.5"/>') },
  app: { label: "App", plural: "Apps", accent: "#1F9E8F",
    glyph: G('<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M3.5 9.5h17M6.5 7.25h.01M9 7.25h.01"/>') },
  workflow: { label: "Workflow", plural: "Workflows", accent: "#C8568F",
    glyph: G('<circle cx="6" cy="6" r="2.25"/><circle cx="6" cy="18" r="2.25"/><circle cx="18" cy="12" r="2.25"/><path d="M8.25 6H10a4 4 0 014 4v0a2 2 0 001.75 2M8.25 18H10a4 4 0 004-4v0a2 2 0 011.75-2"/>') },
};
const world = (kind?: string): World => WORLDS[kind ?? ""] ?? { label: kind ?? "Entidade", plural: kind ?? "", accent: "#888", glyph: WORLDS.object!.glyph };

const STATUS: Record<string, [string, string]> = {
  active: ["Ativo", "success"], pending: ["Pendente", "warning"], suspended: ["Suspenso", "danger"],
  draft: ["Rascunho", "muted"], archived: ["Arquivado", "muted"],
  running: ["Rodando", "info"], waiting: ["Esperando", "warning"], done: ["Concluído", "success"], error: ["Erro", "danger"],
};

const ROLE_LABEL: Record<string, string> = { lab: "admin do Lab", admin: "admin do tenant", member: "membro" };
const ACTIONS: Record<string, string> = {
  "entity.upsert": "Gravar", "entity.archive": "Arquivar", "relation.create": "Ligar", emit: "Avisar",
  "workflow.run": "Rodar workflow", snapshot: "Cópia no R2", "blob.put": "Guardar arquivo", http: "Chamar URL",
  sleep: "Pausa", wait_for_event: "Esperar evento",
};

// Como ler uma relação nos dois sentidos: A —predicado→ B, visto de A (out) e visto de B (in).
const PREDICATES: Record<string, [string, string]> = {
  responde_a: ["responde a", "responsável por"], operada_por: ["operada por", "opera"], pertence_a: ["pertence a", "dono de"],
  mantido_por: ["mantido por", "mantém"], descreve: ["descreve", "descrito por"], usa: ["usa", "usado por"], opera: ["opera", "operada por"],
};
const FACT_PREDICATES: Record<string, string[]> = {
  agent: ["responde_a"], machine: ["operada_por"], object: ["pertence_a", "descreve"], app: ["mantido_por"],
};

// ------------------------------------------------------------ DOM seguro (dados só via textContent)

function h(tag: string, attrs: Any = {}, ...kids: (Node | string | null | undefined | false)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.setAttribute("style", v);
    else if (k.startsWith("on")) (el as any)[k] = v;
    else el.setAttribute(k, String(v));
  }
  for (const k of kids) if (k != null && k !== false) el.append(k);
  return el;
}
const icon = (svg: string, cls = "glyph") => { const s = h("span", { class: cls }); s.innerHTML = svg; return s; };
/** Assinatura: lembra que o card vem do conector do Lab, não de algo gerado na hora. */
const signature = () => { const s = h("span", { class: "signature", title: "Powerhouse Lab · conector" }); s.innerHTML = WORDMARK; return s; };
const pill = (status: string) => { const [t, tone] = STATUS[status] ?? [status, "muted"]; return h("span", { class: `pill ${tone}` }, t); };
const tint = (w: World) => `--accent:${w.accent}`;

const locale = () => app.getHostContext()?.locale || navigator.language || "pt-BR";
function ago(iso?: string) {
  if (!iso) return "";
  const s = (new Date(iso).getTime() - Date.now()) / 1000;
  const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: "auto" });
  const a = Math.abs(s);
  if (a < 45) return rtf.format(Math.round(s), "second");
  if (a < 2700) return rtf.format(Math.round(s / 60), "minute");
  if (a < 79200) return rtf.format(Math.round(s / 3600), "hour");
  return rtf.format(Math.round(s / 86400), "day");
}
const blank = (v: unknown) => v == null || v === "" || (typeof v === "string" && /^\{\{.*\}\}$/.test(v));
const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

// ------------------------------------------------------------ app

const app = new App({ name: "Powerhouse Lab", version: "1.0.0" }, { availableDisplayModes: ["inline"] } as any);
const root = document.getElementById("root")!;
let last: { tool?: string; result?: Result; tenant?: string } = {};
let timer: ReturnType<typeof setTimeout> | undefined;

function paint(node: Node) { root.replaceChildren(node); }

function applyContext(ctx: Any | undefined) {
  if (!ctx) return;
  if (ctx.theme) { applyDocumentTheme(ctx.theme); document.documentElement.style.colorScheme = ctx.theme; }
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
  const i = ctx.safeAreaInsets;
  if (i) root.style.padding = `${Math.max(14, i.top)}px ${Math.max(16, i.right)}px ${Math.max(14, i.bottom)}px ${Math.max(16, i.left)}px`;
}

async function call(name: string, args: Any): Promise<Result> {
  try { return (await app.callServerTool({ name, arguments: args })) as Result; }
  catch (err) { return { isError: true, content: [{ type: "text", text: JSON.stringify({ message: String(err) }) }] }; }
}
const ask = (text: string) => app.sendMessage({ role: "user", content: [{ type: "text", text }] }).catch(() => {});

function render(result: Result) {
  clearTimeout(timer);
  const sc = result.structuredContent;
  if (result.isError || !sc) return paint(errorView(result));
  last.tenant = sc.tenant ?? sc.focus?.tenant ?? last.tenant;
  if (sc.entity) return paint(entityView(sc));
  if (sc.run_id || sc.run) return paint(runView(sc));
  if (sc.tenants) return paint(labView(sc));
  return paint(errorView({ content: [{ type: "text", text: JSON.stringify({ message: "Nada para mostrar aqui." }) }] }));
}

// ------------------------------------------------------------ erro

function errorView(r: Result) {
  let e: Any = {};
  try { e = JSON.parse(r.content?.[0]?.text ?? "{}"); } catch { e = { message: r.content?.[0]?.text }; }
  return h("section", { class: "card error" },
    h("div", { class: "eyebrow" }, "Powerhouse Lab"),
    h("h1", {}, e.message ?? "Algo deu errado."),
    e.nextAction ? h("p", { class: "muted" }, e.nextAction) : null,
    e.code ? h("code", { class: "id" }, e.code) : null,
    h("footer", { class: "actions" }, signature()));
}

// ------------------------------------------------------------ Lab

function labView(sc: Any) {
  const focus = sc.focus;
  const tenant = sc.tenants.find((t: Any) => t.slug === focus?.tenant) ?? sc.tenants[0];
  const counts: Record<string, number> = tenant ? {
    person: tenant.pessoas, agent: tenant.agentes, machine: tenant.maquinas,
    object: tenant.objetos, app: tenant.apps, workflow: tenant.workflows,
  } : {};
  const waiting = (focus?.recent_runs ?? []).filter((r: Any) => r.status === "waiting");

  const switcher = sc.tenants.length > 1
    ? h("div", { class: "segmented", role: "tablist" }, ...sc.tenants.map((t: Any) =>
        h("button", {
          class: t.slug === tenant?.slug ? "on" : "", role: "tab",
          onclick: async () => render(await call("lab_overview", { tenant: t.slug })),
        }, t.name)))
    : null;

  const tiles = h("div", { class: "worlds" }, ...Object.keys(WORLDS).map((kind) => {
    const w = WORLDS[kind]!;
    return h("button", {
      class: "world", style: tint(w), title: `Listar ${w.plural.toLowerCase()}`,
      onclick: () => ask(`Liste ${w.plural.toLowerCase()} do tenant ${tenant?.slug} no Powerhouse Lab.`),
    }, icon(w.glyph), h("strong", {}, String(counts[kind] ?? 0)), h("span", {}, w.plural));
  }));

  const runs = (focus?.recent_runs ?? []).slice(0, 3);
  return h("section", { class: "card" },
    h("header", { class: "head" },
      h("div", {},
        h("div", { class: "eyebrow" }, "Powerhouse Lab"),
        h("h1", {}, tenant?.name ?? "Sem tenant"),
        h("p", { class: "muted small" }, [sc.you?.email, ROLE_LABEL[sc.you?.role] ?? sc.you?.role].filter(Boolean).join(" · "))),
      tenant ? pill(tenant.status) : null),
    switcher,
    tiles,
    waiting.length
      ? h("button", { class: "callout warning", onclick: () => ask(`Mostre as execuções esperando aprovação no tenant ${tenant?.slug}.`) },
          h("strong", {}, `${waiting.length} esperando aprovação`), h("span", {}, "Ver →"))
      : null,
    runs.length
      ? h("ul", { class: "runs" }, ...runs.map((r: Any) =>
          h("li", {}, h("span", { class: `dot ${(STATUS[r.status] ?? [])[1] ?? "muted"}` }), h("span", { class: "mono" }, r.workflow),
            h("span", { class: "muted small" }, ago(r.started_at)))))
      : h("p", { class: "muted small" }, "Nenhuma execução ainda."),
    h("footer", { class: "actions" }, signature(),
      h("button", { class: "primary", onclick: () => ask(`Quero cadastrar algo no tenant ${tenant?.slug} do Powerhouse Lab.`) }, "Cadastrar")));
}

// ------------------------------------------------------------ Entidade (cada tipo, seu mundo)

type Fact = { label: string; value: string; mono?: boolean; href?: string };

function rel(e: Any, predicate: string) {
  return (e.relations?.out ?? []).filter((r: Any) => r.predicate === predicate).map((r: Any) => r.other_name).join(", ");
}

function worldFacts(e: Any): { line?: string; facts: Fact[]; prose?: string; used: string[] } {
  const d = e.data ?? {};
  const f = (label: string, value: unknown, extra: Partial<Fact> = {}): Fact | null =>
    blank(value) ? null : { label, value: show(value), ...extra };
  const keep = (...xs: (Fact | null)[]) => xs.filter(Boolean) as Fact[];
  switch (e.kind) {
    case "person": return {
      line: blank(d.email) ? undefined : d.email,
      facts: keep(f("Papel", d.role), f("Identidade", d.identity?.provider === "mini-id" ? "mini-ID" : d.identity?.provider),
        f("Aprovado por", d.approved_by, { mono: true })),
      used: ["email", "role", "identity", "approved_by"] };
    case "agent": return {
      line: blank(d.model) ? undefined : d.model,
      facts: keep(f("Tipo", d.agent_type), f("Modelo", d.model, { mono: true }), f("Responde a", rel(e, "responde_a"))),
      used: ["agent_type", "model"] };
    case "machine": return {
      line: blank(d.hostname) ? undefined : d.hostname,
      facts: keep(f("Host", d.hostname, { mono: true }), f("Local", d.location), f("Operada por", rel(e, "operada_por"))),
      used: ["hostname", "location"] };
    case "object": return {
      line: blank(d.tipo) ? undefined : String(d.tipo).replaceAll("_", " "),
      prose: blank(d.description) ? undefined : d.description,
      facts: keep(f("Pertence a", rel(e, "pertence_a")), f("Descreve", rel(e, "descreve"))),
      used: ["description", "tipo"] };
    case "app": {
      const url = blank(d.url) ? undefined : String(d.url);
      let host = url; try { host = url ? new URL(url).host : undefined; } catch { /* texto livre */ }
      return { line: host, facts: keep(f("Endereço", url, { href: url, mono: true }), f("Mantido por", rel(e, "mantido_por"))), used: ["url"] };
    }
    default: return { line: e.slug ?? undefined, facts: [], used: [] };
  }
}

function entityView(sc: Any) {
  const e = sc.entity as Any;
  const w = world(e.kind);
  const { line, facts, prose, used } = worldFacts(e);
  const extra = Object.entries(e.data ?? {})
    .filter(([k, v]) => !used.includes(k) && !blank(v))
    .map(([k, v]) => ({ label: k.replaceAll("_", " "), value: show(v) }));
  const all = [...facts, ...extra];
  const shown = all.slice(0, 6);

  const inFacts = FACT_PREDICATES[e.kind] ?? [];
  const links = [
    ...(e.relations?.out ?? []).filter((r: Any) => !inFacts.includes(r.predicate)).map((r: Any) => ({ ...r, dir: "out" })),
    ...(e.relations?.in ?? []).map((r: Any) => ({ ...r, dir: "in" })),
  ].slice(0, 6);

  const card = h("section", { class: "card entity", style: tint(w) },
    h("header", { class: "head" },
      h("div", { class: "who" }, icon(w.glyph, "glyph big"),
        h("div", {},
          h("div", { class: "eyebrow accent" }, w.label + (sc.run_id ? " · novo" : "")),
          h("h1", {}, e.name),
          line ? h("p", { class: "muted small mono-soft" }, line) : null)),
      pill(e.status)),
    prose ? h("p", { class: "prose" }, prose) : null,
    shown.length
      ? h("dl", { class: "facts" }, ...shown.flatMap((x: Fact) => [
          h("dt", {}, x.label),
          h("dd", { class: x.mono ? "mono" : "" },
            x.href ? h("a", { href: "#", onclick: (ev: Event) => { ev.preventDefault(); app.openLink({ url: x.href! }).catch(() => {}); } }, x.value) : x.value),
        ]))
      : null,
    all.length > shown.length ? h("p", { class: "muted small" }, `+${all.length - shown.length} campos`) : null,
    links.length
      ? h("div", { class: "links" }, ...links.map((r: Any) => {
          const ow = world(r.other_kind);
          const words = PREDICATES[r.predicate];
          const plain = r.predicate.replaceAll("_", " ");
          const label = r.dir === "out"
            ? `${words?.[0] ?? plain} ${r.other_name}`
            : words ? `${words[1]} ${r.other_name}` : `${r.other_name} ${plain}`;
          return h("button", { class: "chip", style: tint(ow), title: `Abrir ${r.other_name}`,
            onclick: () => ask(`Mostre ${r.other_name} (id ${r.dir === "out" ? r.to_id : r.from_id}) no Powerhouse Lab.`) },
            icon(ow.glyph, "glyph tiny"), label);
        }))
      : null,
    h("footer", { class: "meta" },
      h("code", { class: "id", title: "id" }, e.id),
      h("span", { class: "muted small" }, `atualizado ${ago(e.updated_at)}`)),
    h("footer", { class: "actions" }, signature(),
      h("button", { onclick: () => ask(`Quero ligar ${e.name} (id ${e.id}) a outra entidade no Powerhouse Lab.`) }, "Ligar"),
      h("button", { class: "primary", onclick: () => ask(`Quero editar ${e.name} (id ${e.id}) no Powerhouse Lab.`) }, "Editar")));

  // Resultados sem relações (ex.: update_entity) completam o card com get_entity.
  if (!e.relations && e.id) {
    call("get_entity", { tenant: sc.tenant, id: e.id }).then((r) => {
      if (!r.isError && r.structuredContent?.entity) render({ structuredContent: { ...r.structuredContent, run_id: sc.run_id } });
    });
  }
  return card;
}

// ------------------------------------------------------------ Execução

function runView(sc: Any) {
  const run = sc.run ?? { id: sc.run_id, status: sc.status, output: sc.result, workflow: sc.workflow };
  const status: string = run.status;
  const steps: Any[] = sc.steps ?? [];
  const waitingFor: string[] = sc.waiting_for ?? [];
  const out = (run.output ?? {}) as Any;
  const waitIdx = status === "waiting" ? steps.findIndex((s) => s.do === "wait_for_event" && !(s.id in out)) : -1;

  const stepState = (s: Any, i: number) => {
    if (status === "error") return s.id in out ? "done" : i === steps.findIndex((x) => !(x.id in out)) ? "error" : "pending";
    if (status === "done") return s.id in out ? "done" : "skipped";
    if (status === "waiting") return i < waitIdx ? "done" : i === waitIdx ? "current" : "pending";
    return i === 0 || steps[i - 1]?.id in out ? (s.id in out ? "done" : "current") : "pending";
  };

  const created = Object.values(out).find((v: any) => v && typeof v === "object" && v.id && v.kind && v.name) as Any | undefined;
  const w = WORLDS.workflow!;

  const approve = waitingFor.find((t) => t.startsWith("approval.granted."));
  const card = h("section", { class: "card run", style: tint(w) },
    h("header", { class: "head" },
      h("div", { class: "who" }, icon(w.glyph, "glyph big"),
        h("div", {},
          h("div", { class: "eyebrow accent" }, "Execução"),
          h("h1", {}, sc.workflow_name ?? run.workflow ?? run.workflow_slug ?? "workflow"),
          h("p", { class: "muted small" }, run.started_at ? `começou ${ago(run.started_at)}` : ""))),
      h("span", { class: `pill ${(STATUS[status] ?? [])[1] ?? "muted"} ${status === "running" ? "live" : ""}` }, (STATUS[status] ?? [status])[0])),
    steps.length
      ? h("ol", { class: "steps" }, ...steps.map((s, i) => {
          const st = stepState(s, i);
          return h("li", { class: st }, h("span", { class: "tick" }),
            h("span", {}, ACTIONS[s.do] ?? s.do), h("span", { class: "muted small mono-soft" }, s.id));
        }))
      : null,
    status === "waiting" && waitingFor.length
      ? h("div", { class: "callout warning" },
          h("div", {}, h("strong", {}, approve ? "Esperando aprovação" : "Esperando um evento"),
            h("div", { class: "muted small mono-soft" }, waitingFor[0])),
          h("button", {
            class: "primary",
            onclick: async (ev: Event) => {
              const b = ev.currentTarget as HTMLButtonElement;
              b.disabled = true; b.textContent = "Enviando…";
              const r = await call("emit_event", { tenant: sc.tenant, type: waitingFor[0], payload: approve ? { by: sc.you_id } : {} });
              if (r.isError) { b.disabled = false; b.textContent = "Tentar de novo"; return; }
              app.updateModelContext({ content: [{ type: "text", text: `O usuário ${approve ? "aprovou" : "continuou"} a execução ${run.id} pelo card (evento ${waitingFor[0]}).` }] }).catch(() => {});
              poll(sc.tenant, run.id, 1200);
            },
          }, approve ? "Aprovar" : "Continuar"))
      : null,
    status === "error" && out.error ? h("p", { class: "callout danger small" }, String(out.error)) : null,
    created
      ? h("button", { class: "chip", style: tint(world(created.kind)), onclick: () => ask(`Mostre ${created.name} (id ${created.id}) no Powerhouse Lab.`) },
          icon(world(created.kind).glyph, "glyph tiny"), `${world(created.kind).label}: ${created.name}`)
      : null,
    h("footer", { class: "meta" }, h("code", { class: "id" }, run.id),
      run.finished_at ? h("span", { class: "muted small" }, `terminou ${ago(run.finished_at)}`) : null),
    h("footer", { class: "actions" }, signature()));

  if (status === "running") poll(sc.tenant, run.id, 1500);
  else if (status === "waiting") poll(sc.tenant, run.id, 6000);
  return card;
}

let polls = 0;
function poll(tenant: string, runId: string, ms: number) {
  clearTimeout(timer);
  if (++polls > 120) return;
  timer = setTimeout(async () => {
    const r = await call("run_status", { tenant, run_id: runId });
    if (!r.isError && r.structuredContent) render(r);
  }, ms);
}

// ------------------------------------------------------------ início

paint(h("section", { class: "card skeleton" }, h("div", { class: "bar w40" }), h("div", { class: "bar w70" }), h("div", { class: "bar w55" }),
  h("footer", { class: "actions" }, signature())));

app.ontoolinput = (p) => { last.tenant = (p.arguments as Any)?.tenant ?? last.tenant; };
app.ontoolresult = (r) => { last.result = r as Result; polls = 0; render(r as Result); };
app.ontoolcancelled = () => paint(errorView({ content: [{ type: "text", text: JSON.stringify({ message: "A chamada foi cancelada." }) }] }));
app.onhostcontextchanged = (ctx) => applyContext(ctx as Any);
app.onteardown = async () => { clearTimeout(timer); return {}; };

await app.connect();
applyContext(app.getHostContext() as Any);
