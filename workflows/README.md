# workflows/

The n8n workflows are built in the n8n editor. This folder holds the importable workflows and everything pasted into them.

| Folder | What |
|---|---|
| `exports/` | The 18 workflows as 20 n8n JSON files (08 is three files), ready to import ([docs/runbook.md](../docs/runbook.md), Part 5). Credentials are never exported |
| `specs/` | One document per workflow: its trigger, the nodes it contains and how they connect. Start at [specs/README.md](specs/README.md) |
| `code/` | The JavaScript of the Code nodes. Each file names its node and workflow in its first line |
| `sql/` | The queries of the Postgres nodes. Each file names its node and workflow in its first line |

After you change a workflow in the editor, export it again into `exports/`. After you change a file in `code/` or `sql/`, paste it into its node: the nodes hold their own copy. Start a pasted query at its first line of SQL, because n8n evaluates every double-brace expression, even inside a comment.
