// =====================================================================
// POWERHOUSE LAB · VOCABULÁRIO DE ERROS
// Um só vocabulário para o MCP (erro de ferramenta) e para o HTTP
// (Problem Details, RFC 9457). Cada código tem a frase para pessoas e o
// próximo passo para quem chama (pessoa, app ou LLM).
// =====================================================================

export const ERRORS = {
  UNAUTHENTICATED: { status: 401, message: "Falta login ou o token não vale.", nextAction: "Entre de novo pelo mini-ID (ou envie um token válido)." },
  NO_ACCESS: { status: 403, message: "Você não tem acesso ao Lab.", nextAction: "Peça a um admin de um tenant para convidar você." },
  TENANT_REQUIRED: { status: 400, message: "Há mais de um tenant e nenhum foi indicado.", nextAction: "Chame lab_overview (ou GET /me) para ver os tenants e repita passando `tenant`." },
  TENANT_NOT_FOUND: { status: 404, message: "Tenant não encontrado.", nextAction: "Chame lab_overview (ou GET /me) e use um slug da lista." },
  TENANT_FORBIDDEN: { status: 403, message: "Você não tem acesso a esse tenant.", nextAction: "Pare. Um admin do tenant pode convidar você." },
  TENANT_INACTIVE: { status: 423, message: "O tenant não está ativo (provisionando ou suspenso).", nextAction: "Não tente de novo agora; avise o usuário." },
  FORBIDDEN: { status: 403, message: "Seu papel neste tenant não permite isso.", nextAction: "Pare e avise o usuário. Um admin do tenant pode fazer isso." },
  NOT_FOUND: { status: 404, message: "Registro não encontrado.", nextAction: "Use search (ou GET .../entities) para achar o id certo. Não invente ids." },
  INVALID: { status: 400, message: "Os dados enviados não passaram na validação.", nextAction: "Leia o detalhe, corrija e tente uma vez." },
  CONFLICT: { status: 409, message: "Conflito com o estado atual (ex.: workflow desligado).", nextAction: "Leia o estado atual antes de tentar de novo." },
  METHOD_NOT_ALLOWED: { status: 405, message: "Método HTTP não aceito nesta rota.", nextAction: "Veja os métodos em /openapi.json." },
  ORIGIN_NOT_ALLOWED: { status: 403, message: "Esta origem não pode chamar o Lab pelo navegador.", nextAction: "Peça para incluir a origem na lista do Lab." },
  PAYLOAD_TOO_LARGE: { status: 413, message: "O corpo da requisição é grande demais.", nextAction: "Envie menos dados de uma vez." },
  RATE_LIMITED: { status: 429, message: "Muitas chamadas seguidas.", nextAction: "Espere o tempo de Retry-After e tente de novo." },
  INVITES_UNAVAILABLE: { status: 503, message: "O mini-ID não aceitou o pedido de convite agora.", nextAction: "Não repita. Avise o usuário; ele pode convidar em id.danpowerhouse.com/admin." },
  UNAVAILABLE: { status: 503, message: "Este recurso está desligado ou indisponível agora.", nextAction: "Não repita agora; avise o usuário." },
  INTERNAL: { status: 500, message: "O Lab não conseguiu concluir a operação.", nextAction: "Não repita escritas às cegas. Releia o registro afetado." },
} as const;

export type ErrorCode = keyof typeof ERRORS;
export const ERROR_CODES = Object.keys(ERRORS) as ErrorCode[];

/** Código padrão de um status HTTP, quando quem lançou o erro não deu um código. */
export function codeForStatus(status: number): ErrorCode {
  switch (status) {
    case 400: return "INVALID";
    case 401: return "UNAUTHENTICATED";
    case 403: return "FORBIDDEN";
    case 404: return "NOT_FOUND";
    case 405: return "METHOD_NOT_ALLOWED";
    case 409: return "CONFLICT";
    case 413: return "PAYLOAD_TOO_LARGE";
    case 423: return "TENANT_INACTIVE";
    case 429: return "RATE_LIMITED";
    case 503: return "UNAVAILABLE";
    default: return "INTERNAL";
  }
}

/** Endereço que identifica o tipo do problema (RFC 9457 `type`). */
export const problemType = (code: ErrorCode) => `https://lab.danpowerhouse.com/problems/${code.toLowerCase().replaceAll("_", "-")}`;

/** Problem Details (RFC 9457) com o código do Lab. */
export function problem(code: ErrorCode, detail?: string, status: number = ERRORS[code].status, extra: Record<string, unknown> = {}) {
  return {
    type: problemType(code),
    title: ERRORS[code].message,
    status,
    code,
    ...(detail ? { detail } : {}),
    next_action: ERRORS[code].nextAction,
    ...extra,
  };
}
