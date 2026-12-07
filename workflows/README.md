# workflows/

The n8n workflows are built in the n8n editor. This folder holds the importable workflows and everything pasted into them.

| Folder | What |
|---|---|
| `exports/` | The 18 workflows as 20 n8n JSON files (08 is three files), for importing one by one ([docs/runbook.md](../docs/runbook.md), Part 5). Credentials are never exported |
| `package/` | `kube-resolve.n8np`: an n8n package with all 20 workflows and the seven credentials as placeholders, imported at once with the n8n CLI. The recommended way to install ([package/README.md](package/README.md)) |
| `specs/` | One document per workflow: its trigger, the nodes it contains and how they connect. Start at [specs/README.md](specs/README.md) |
| `code/` | The JavaScript of the Code nodes. Each file names its node and workflow in its first line |
| `sql/` | The queries of the Postgres nodes. Each file names its node and workflow in its first line |
| `ai/prompts/` | The system prompt sent to the AI model. The reference copy of the prompt used by `04 ai-analyze`. The workflow itself reads the text from its `Prompt` node, so after editing a prompt here, paste it into that node |

After you change a workflow in the editor, export it again into `exports/` and rebuild the package ([package/README.md](package/README.md)). After you change a file in `code/` or `sql/`, paste it into its node: the nodes hold their own copy. Start a pasted query at its first line of SQL, because n8n evaluates every double-brace expression, even inside a comment.
