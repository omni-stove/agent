# Code rules

In a JSDoc or docblock, state what the function does, its inputs and outputs, and how it is used. In any other comment, state only why the straightforward alternative was not taken, or the constraint that binds the code. Delete a comment that restates the implementation, also in code you did not write.

Change a generated file by changing its source and regenerating it.

| Generated file                         | Source                              | Regenerate           |
| -------------------------------------- | ----------------------------------- | -------------------- |
| `apps/agent/worker-configuration.d.ts` | `apps/agent/wrangler.jsonc`         | `make cf-typegen`    |
| `apps/agent/src/planner/types.ts`      | `apps/agent/src/planner/schemas/`   | `make planner-types` |
| `apps/agent/src/results/types.ts`      | `apps/agent/src/results/schemas/`   | `make result-types`  |

The schemas in `src/planner/schemas/` and `src/results/schemas/` are byte-for-byte copies of `omni-stove/.github`'s `schemas/`: change them there and copy the files over. Until `src/results/schemas/` is copied into `omni-stove/.github`, this repo's copy is the only one. They may use only the keywords `src/planner/validate.ts` supports.
