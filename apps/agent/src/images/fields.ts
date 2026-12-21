// Apart from card.ts, which reaches the chat platforms by its imports: the platforms' adapters need these IDs.

/**
 * Every action ID on an image request's card starts with this, so the action handler can tell its buttons apart
 * from the other cards'.
 */
export const IMAGE_ACTION_PREFIX = "image:";

/** The action ID of the button that opens `detailsModal`. */
export const OPEN_ACTION = `${IMAGE_ACTION_PREFIX}open`;

/**
 * The action ID of the button in `detailsModal` that opens `templateModal`, which the Slack adapter puts in place of the
 * text input of this ID.
 */
export const NEW_TEMPLATE_ACTION = `${IMAGE_ACTION_PREFIX}new_template`;

/**
 * The action ID of the button in `detailsModal` that writes the prompt from what is entered and the template picked, and
 * shows it in that modal; the Slack adapter puts it in place of the text input of this ID.
 */
export const SUGGEST_PROMPT_ACTION = `${IMAGE_ACTION_PREFIX}suggest_prompt`;

/** The ID of the modal's file input, which the Slack and Discord adapters put in place of the text input of this ID. */
export const UPLOAD_FIELD = "reference_upload";

/** The ID of the modal's select of the role of the files in {@link UPLOAD_FIELD}; read it with `parseRole`. */
export const UPLOAD_ROLE_FIELD = "reference_upload_role";
