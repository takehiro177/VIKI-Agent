/** Words for what a VIKI chat runs on, from its session's `info` (`session.started`). Anthropic's
 * branding rules for products built on its Agent SDK allow "Powered by Claude", and ask that such
 * a product never present itself as Claude Code, so a chat names Claude that way. */
import { t } from "../../i18n/t";
import type { ModelOption } from "../../protocol";
import { type ConnectionLabel, modelLabel } from "../Profiles/modelLabel";

/** Whether `model` is a saved model connection (`viki-llm/<id>/<model>`) rather than the Claude
 * Code sign-in. The same test the Composer's model chip and prestart chip use. */
export function isConnectionModel(model: string): boolean {
  return model.startsWith("viki-llm/");
}

/** The saved connection's name for a `viki-llm/…` model, when `connections` lists it. */
export function connectionName(
  model: string,
  connections: readonly ConnectionLabel[],
): string | null {
  return connections.find((row) => row.model_ref === model)?.name ?? null;
}

/** "Powered by Claude · Sonnet · low" on the Claude Code sign-in; "<connection> · <model>" on a
 * saved connection (its native model id while the connection list is not read). The model's label
 * is the one the model menu shows; an empty effort is left out. */
export function runsOn(
  model: string,
  effort: string,
  models: readonly ModelOption[] | undefined,
  connections: readonly ConnectionLabel[],
): string {
  if (isConnectionModel(model)) return modelLabel(model, null, connections);
  const label = models?.find((option) => option.value === model)?.label;
  const parts = [t("common.model.powered_by_claude"), label && label !== "" ? label : model];
  if (effort !== "") parts.push(effort);
  return parts.join(" · ");
}
