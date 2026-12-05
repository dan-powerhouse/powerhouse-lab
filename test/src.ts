// Único ponto onde os testes importam código interno do Lab.
export { ensureControlPlane, tenantStub, eventKey, splitSql, cleanError, errorResponse, HttpError } from "../src/shared/util";
export { render } from "../src/executor/automacao";
export { ACTIONS, ACTION_HANDLERS, CONTROL_STEPS } from "../src/executor/passos";
export { KINDS } from "../src/registro/tipos";
export { SCOPES } from "../src/espacos/tipos";
export { COMMANDS } from "../src/acesso/admin";
