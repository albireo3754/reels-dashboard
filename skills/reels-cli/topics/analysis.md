# Image and frame analysis

Analyze a project folder's images and frames, search the descriptions, keep human corrections, and choose usable representatives.

Tools: `reels tools --group analysis`. Writes take `--expected-revision` from `search-analysis` (or `get-analysis-selection` for selection writes).

- `reels start-analysis --project-id <card> --folder <path>` analyzes a linked folder with the selected analyzer. It calls a model, so run it only when asked; `--isolated` records a comparison run that never replaces the effective results.
- `reels search-analysis --project-id <card> [--query <text>]` searches descriptions, tags, OCR and corrections, with run progress and the revision.
- `reels correct-analysis` keeps a human correction separate from model results.
- `reels run-analysis-selection` collects usable candidates, groups similar images and picks representatives with reasons; `get-analysis-selection` reads them and `update-analysis-selection` records the user's choice or actual use.
