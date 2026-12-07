// Gerado a partir de skills/ por: npm run build:skills (não editar à mão).
// O catálogo do Lab: SKILLs de sistema e capacidades, dentro do bundle do Worker.

import system_offboard_entity_md from "../../skills/system/offboard-entity/SKILL.md";
import system_offboard_entity_wf from "../../skills/system/offboard-entity/workflow.json";
import system_onboard_agent_md from "../../skills/system/onboard-agent/SKILL.md";
import system_onboard_agent_wf from "../../skills/system/onboard-agent/workflow.json";
import system_onboard_app_md from "../../skills/system/onboard-app/SKILL.md";
import system_onboard_app_wf from "../../skills/system/onboard-app/workflow.json";
import system_onboard_machine_md from "../../skills/system/onboard-machine/SKILL.md";
import system_onboard_machine_wf from "../../skills/system/onboard-machine/workflow.json";
import system_onboard_object_md from "../../skills/system/onboard-object/SKILL.md";
import system_onboard_object_wf from "../../skills/system/onboard-object/workflow.json";
import system_onboard_person_md from "../../skills/system/onboard-person/SKILL.md";
import system_onboard_person_wf from "../../skills/system/onboard-person/workflow.json";
import catalog_aprovacao_de_cadastro_md from "../../skills/catalog/aprovacao-de-cadastro/SKILL.md";
import catalog_aprovacao_de_cadastro_wf from "../../skills/catalog/aprovacao-de-cadastro/workflow.json";
import catalog_backup_diario_md from "../../skills/catalog/backup-diario/SKILL.md";
import catalog_backup_diario_wf from "../../skills/catalog/backup-diario/workflow.json";
import catalog_inventario_de_maquinas_md from "../../skills/catalog/inventario-de-maquinas/SKILL.md";
import catalog_inventario_de_maquinas_wf from "../../skills/catalog/inventario-de-maquinas/workflow.json";

export type BundledSkill = { space: "system" | "catalog"; name: string; markdown: string; definition: unknown };

export const CATALOG: readonly BundledSkill[] = [
  { space: "system", name: "offboard-entity", markdown: system_offboard_entity_md, definition: system_offboard_entity_wf },
  { space: "system", name: "onboard-agent", markdown: system_onboard_agent_md, definition: system_onboard_agent_wf },
  { space: "system", name: "onboard-app", markdown: system_onboard_app_md, definition: system_onboard_app_wf },
  { space: "system", name: "onboard-machine", markdown: system_onboard_machine_md, definition: system_onboard_machine_wf },
  { space: "system", name: "onboard-object", markdown: system_onboard_object_md, definition: system_onboard_object_wf },
  { space: "system", name: "onboard-person", markdown: system_onboard_person_md, definition: system_onboard_person_wf },
  { space: "catalog", name: "aprovacao-de-cadastro", markdown: catalog_aprovacao_de_cadastro_md, definition: catalog_aprovacao_de_cadastro_wf },
  { space: "catalog", name: "backup-diario", markdown: catalog_backup_diario_md, definition: catalog_backup_diario_wf },
  { space: "catalog", name: "inventario-de-maquinas", markdown: catalog_inventario_de_maquinas_md, definition: catalog_inventario_de_maquinas_wf },
];
