/** Thrown when a checklist template does not fit, with what is wrong as its message, which can be shown to the admin. */
export class ChecklistTemplateError extends Error {
	override name = "ChecklistTemplateError";
}
