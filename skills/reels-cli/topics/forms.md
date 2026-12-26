# Shared input forms

Ask the user structured questions through the dashboard's shared form, wait for answers, and record how they were applied.

Tools: `reels tools --group forms`. Writes take `--expected-revision`, the revision `form-get` returns.

## Flow

1. `reels forms-list [--project-id <card>]` to find an existing form before creating one (newest first with all answers, so add `--limit 3` when you only need the latest); `reels form-create` makes a photo-backed form without starting a workflow.
2. `reels form-open --form-id <id>` returns the shared URL (`--surface desktop` focuses the form window in the running app). `open-input-form` opens the form/result window.
3. `reels form-wait --form-id <id> --after-revision <rev>` waits up to 60 seconds for the form to change after the revision you last read; repeat it with the new revision while the user answers. `form-get` reads the form and answers; `form-results` returns them in question order with `unknown`/`omit` states.
4. After using the answers, `reels form-apply --form-id <id> --expected-revision <rev>` records how they were applied (`--summary`, `--evidence` with real files).

Answers come from the user. Never fill in answers yourself or submit to get past a form; `unknown` and `omit` are valid answers. `form-save` saves answers the user gave you in chat. `form-media` reads one registered question image and `form-artifact` one registered text result; neither reads arbitrary paths. `form-sync` reconnects a saved submission to its workflow after an interruption.
