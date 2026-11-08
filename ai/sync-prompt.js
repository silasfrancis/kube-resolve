#!/usr/bin/env node
// Copies a prompt file into the Code-node snippet that sends it, so the text pasted into n8n and the text in Git are the same.
//   node ai/sync-prompt.js [prompt file]      default ai/prompts/diagnose-v1.txt; the file name (without .txt) is the prompt version
//   node ai/sync-prompt.js --check            exit 1 when the snippet is out of date (CI and tests/unit/ai.test.js do the same)
// The prompt must not contain a backtick or ${ (it is written into a template literal).
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SNIPPET = path.join(ROOT, 'workflows', 'code', '17-ai-build-prompt.js');
const args = process.argv.slice(2);
const check = args.includes('--check');
const file = args.find((a) => !a.startsWith('--')) || path.join(ROOT, 'ai', 'prompts', 'diagnose-v1.txt');

const version = path.basename(file, '.txt');
const prompt = fs.readFileSync(file, 'utf8').replace(/\s+$/, '');
if (/[`\\]|\$\{/.test(prompt)) { console.error('the prompt must not contain a backtick, a backslash or ${'); process.exit(2); }

const src = fs.readFileSync(SNIPPET, 'utf8');
const re = /\/\/ BEGIN PROMPT\n[\s\S]*?\/\/ END PROMPT/;
if (!re.test(src)) { console.error('markers BEGIN PROMPT / END PROMPT not found in ' + SNIPPET); process.exit(2); }
const block = `// BEGIN PROMPT\nconst PROMPT_VERSION = '${version}';\nconst SYSTEM_PROMPT = String.raw\`${prompt}\`;\n// END PROMPT`;
const next = src.replace(re, () => block);
if (check) {
  if (next !== src) { console.error('workflows/code/17-ai-build-prompt.js is out of date: run  task ai:sync'); process.exit(1); }
  console.log('prompt snippet is in sync with ' + path.relative(ROOT, file));
} else {
  fs.writeFileSync(SNIPPET, next);
  console.log(`wrote ${version} (${prompt.length} characters) into ${path.relative(ROOT, SNIPPET)}`);
}
