import type { Env } from "../types";
import {
	IMAGE_PROVIDER_KEYS,
	IMAGE_PROVIDERS,
	type ImageGenerator,
	type ImageProvider,
	imageGenerator,
} from "./generators";
import { IMAGE_USE_NAMES, type ImageUse } from "./purposes";

/** The key of `IMAGE_MODELS` that sets the model of every use not named on its own. */
export const DEFAULT_IMAGE_USE = "default";

/** Added to a use in `IMAGE_MODELS`, sets the model that draws it when there are reference images. */
export const REFERENCE_SUFFIX = "+ref";

/** A service and one of its models, as an entry of `IMAGE_MODELS` names them. */
export interface ImageModelRef {
	provider: ImageProvider;
	model: string;
}

/** What {@link parseImageModels} read from `IMAGE_MODELS`. */
export interface ImageModels {
	/** The model of each use, for the uses that have one, the default filled in. */
	models: Partial<Record<ImageUse, ImageModelRef>>;
	/** The model of each use when there are reference images, for the uses set apart, the default filled in. */
	referenceModels: Partial<Record<ImageUse, ImageModelRef>>;
	/** The entries that could not be read, in the order written, each with why, for the caller to warn about. */
	invalid: string[];
}

/**
 * Reads the `IMAGE_MODELS` env var: which service and model draws each use of `generate_image`. Entries are
 * `<use>=<provider>:<model>`, separated by commas, with spaces around them and empty entries ignored, e.g.
 * `default=openai:gpt-image-2, character=modelslab:<model id>, background=fal:fal-ai/flux/dev`. The use is a
 * key of `IMAGE_USES` or `default`, which sets every use not named; with `+ref` after it, the entry sets the model
 * used when there are reference images, which is otherwise the use's own. The model is the service's own ID
 * and may contain `:` and `/`. A later entry for the same use wins. Unset or empty sets no model.
 *
 * @param value The env var's value.
 * @returns The model of each use, and the entries that name no use or provider or no model.
 */
export function parseImageModels(value: string | undefined): ImageModels {
	const named: Partial<Record<ImageUse, ImageModelRef>> = {};
	const namedReference: Partial<Record<ImageUse, ImageModelRef>> = {};
	let fallback: ImageModelRef | null = null;
	let referenceFallback: ImageModelRef | null = null;
	const invalid: string[] = [];
	for (const entry of (value ?? "").split(",")) {
		const trimmed = entry.trim();
		if (trimmed === "") {
			continue;
		}
		const equals = trimmed.indexOf("=");
		const colon = trimmed.indexOf(":", equals + 1);
		if (equals === -1 || colon === -1) {
			invalid.push(`${trimmed} (not <use>=<provider>:<model>)`);
			continue;
		}
		const key = trimmed.slice(0, equals).trim();
		const forReferences = key.endsWith(REFERENCE_SUFFIX);
		const use = forReferences ? key.slice(0, -REFERENCE_SUFFIX.length) : key;
		const provider = trimmed.slice(equals + 1, colon).trim();
		const model = trimmed.slice(colon + 1).trim();
		if (
			use !== DEFAULT_IMAGE_USE &&
			!(IMAGE_USE_NAMES as string[]).includes(use)
		) {
			invalid.push(`${trimmed} (no use ${use})`);
			continue;
		}
		if (!(IMAGE_PROVIDERS as string[]).includes(provider)) {
			invalid.push(`${trimmed} (no provider ${provider})`);
			continue;
		}
		if (model === "") {
			invalid.push(`${trimmed} (no model)`);
			continue;
		}
		const ref = { provider: provider as ImageProvider, model };
		if (use !== DEFAULT_IMAGE_USE) {
			(forReferences ? namedReference : named)[use as ImageUse] = ref;
		} else if (forReferences) {
			referenceFallback = ref;
		} else {
			fallback = ref;
		}
	}
	const models: Partial<Record<ImageUse, ImageModelRef>> = {};
	const referenceModels: Partial<Record<ImageUse, ImageModelRef>> = {};
	for (const use of IMAGE_USE_NAMES) {
		const ref = named[use] ?? fallback;
		if (ref !== null) {
			models[use] = ref;
		}
		const referenceRef = namedReference[use] ?? referenceFallback;
		if (referenceRef !== null) {
			referenceModels[use] = referenceRef;
		}
	}
	return { models, referenceModels, invalid };
}

/** The env vars {@link imageGeneratorsFrom} reads. The Worker's `Env` satisfies it. */
export type ImageEnv = Pick<
	Env,
	"IMAGE_MODELS" | (typeof IMAGE_PROVIDER_KEYS)[ImageProvider]
>;

/** What {@link imageGeneratorsFrom} built. */
export interface ImageGenerators {
	/** The generator of each use whose model is set and whose provider's API key is set. */
	generators: Partial<Record<ImageUse, ImageGenerator>>;
	/** The entries of `IMAGE_MODELS` that could not be read and the providers missing their key, for the caller to warn about. */
	problems: string[];
}

/**
 * Builds the generator of each use from `IMAGE_MODELS` and the providers' API keys
 * (`OPENAI_API_KEY`, `GEMINI_API_KEY`, `FAL_KEY`, `MODELSLAB_API_KEY`).
 *
 * @param env The Worker's env.
 * @returns The generators, for `generate_image`; a use whose provider has no key is left out and reported.
 */
export function imageGeneratorsFrom(env: ImageEnv): ImageGenerators {
	const { models, referenceModels, invalid } = parseImageModels(
		env.IMAGE_MODELS,
	);
	const generators: Partial<Record<ImageUse, ImageGenerator>> = {};
	const missing = new Set<string>();
	const build = (ref: ImageModelRef): ImageGenerator | null => {
		const keyName = IMAGE_PROVIDER_KEYS[ref.provider];
		const apiKey = env[keyName];
		if (apiKey === undefined || apiKey === "") {
			missing.add(`${keyName} is not set for ${ref.provider}`);
			return null;
		}
		return imageGenerator(ref.provider, { apiKey, model: ref.model });
	};
	for (const use of IMAGE_USE_NAMES) {
		const ref = models[use];
		const generator = ref === undefined ? null : build(ref);
		if (generator === null) {
			continue;
		}
		const referenceRef = referenceModels[use];
		const forReferences =
			referenceRef === undefined ? null : build(referenceRef);
		generators[use] =
			forReferences === null
				? generator
				: withReferenceGenerator(generator, forReferences);
	}
	return { generators, problems: [...invalid, ...missing] };
}

/** Draws with `forReferences` when there are reference images, else with `plain`. */
function withReferenceGenerator(
	plain: ImageGenerator,
	forReferences: ImageGenerator,
): ImageGenerator {
	return {
		references: forReferences.references,
		generate: (request) =>
			(request.references?.length ? forReferences : plain).generate(request),
	};
}
