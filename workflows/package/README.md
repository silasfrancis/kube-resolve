# workflows/package/

`kube-resolve.n8np` is an [n8n package](https://docs.n8n.io/build/manage-workflows/n8n-packages.md): one file with all 20 workflows (01 to 18, with 08 as three) and the seven credentials the workflows use. **This is the recommended way to install the workflows.** It replaces importing the files in [`../exports/`](../exports/) one by one.

The credentials in the package are empty placeholders with the right names and types. n8n never exports credential data, so you fill in your own values after the import.

## Requirements

- The platform stack is running and you have created the n8n owner account ([runbook.md](../../docs/runbook.md), Part 3).
- n8n 2.27.0 or newer.
- Node.js on the host (`scripts/install-tools.sh` installs it).
- An n8n API key created by the owner: **Settings, n8n API**.

## Import it

From the repository root, on any machine that can reach your n8n:

```bash
export N8N_URL=<address of your n8n>
export N8N_API_KEY=<your API key>
npx @n8n/cli package import --file=workflows/package/kube-resolve.n8np
```

`N8N_URL` is the base address of your n8n, for example `https://n8n.example.com`. It must reach the n8n API directly

n8n checks the whole package before it writes anything. If something blocks the import, nothing is written and every problem is listed, so you can fix them and run the command again.

## What you get

- The 20 workflows, unpublished. The links between workflows and the Error Workflow settings are kept.
- Seven empty credentials named as in [n8n-credentials.md](../../docs/n8n-credentials.md).

A workflow that uses a placeholder credential cannot be published until you fill the credential in.

## Next

Continue at [runbook.md](../../docs/runbook.md), Part 5:

1. Fill in the seven credentials (5.2).
2. Check the links between workflows (5.3).
3. Set the values in `17 settings` (5.4).
4. Publish the workflows (5.5).

## If the import is refused

| Message | What to do |
|---|---|
| `403` naming an API key scope | Create the key as the owner, or add the scope it names |
| `403` naming a license feature | A project package needs a license that supports team projects. Import the files in `../exports/` one by one instead (runbook, Part 5.1) |
| `413` | The upload is larger than the instance allows. Raise `N8N_PAYLOAD_SIZE_MAX` on n8n |
| A list of issues | Read each one. A missing node type means the n8n version is older than the package's |

Running the import again is safe: a workflow that already exists is updated in place rather than duplicated.

## Look inside

A package is a gzip-compressed tar archive:

```bash
tar -tzf workflows/package/kube-resolve.n8np
```

## Rebuild it

After you change workflows, export the project again from the n8n that holds them.

```bash
export N8N_URL=<address of your n8n>
export N8N_API_KEY=<your API key>
npx @n8n/cli package export --project-id=<project ID> --output=workflows/package/kube-resolve.n8np
```

Export the same workflows into `../exports/` as well, so both ways of installing stay in step.
