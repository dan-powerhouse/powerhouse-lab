// Único ponto onde os testes importam código interno do Lab.
export { ensureControlPlane, tenantStub, eventKey, splitSql, cleanError, errorResponse, HttpError } from "../src/shared/util";
export { render } from "../src/executor/automacao";
export { ACTIONS, ACTION_HANDLERS, CONTROL_STEPS } from "../src/executor/passos";
export { KINDS } from "../src/registro/tipos";
export { VISIBILITIES } from "../src/espacos/tipos";
export { COMMANDS } from "../src/acesso/admin";
export { CATALOG } from "../src/espacos/catalogo.gen";
export { catalog, catalogFromR2, ensureCatalog, syncCatalog } from "../src/espacos/catalogo";
export { buildPackage, parsePackage, versionOf } from "../src/espacos/skills";
export { validateDefinition } from "../src/espacos/validacao";
export { ROUTES } from "../src/index";
