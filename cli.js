#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { extractSession, formatMarkdown, formatText } = require('./index.js');

const args = process.argv.slice(2);

// Parse flags
const flags = {};
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--format' && args[i + 1]) { flags.format = args[++i]; continue; }
  if (args[i] === '--max-content' && args[i + 1]) { flags.maxContent = parseInt(args[++i], 10); continue; }
  if (args[i] === '--no-tools') { flags.noTools = true; continue; }
  if (args[i] === '--stats') { flags.stats = true; continue; }
  if (args[i] === '--stdin') { flags.stdin = true; continue; }
  if (args[i] === '--help' || args[i] === '-h') { flags.help = true; continue; }
  if (args[i] === '--json') { flags.format = 'json'; continue; }
  if (args[i].startsWith('-')) { console.error(`Unknown flag: ${args[i]}`); process.exit(1); }
  positional.push(args[i]);
}

if (flags.help || (!positional.length && !flags.stdin)) {
  console.log(`logslim — Extract signal from LLM session transcripts

Usage:
  logslim <file.jsonl> [file2.jsonl ...] [options]
  cat session.jsonl | logslim --stdin

Options:
  --format <md|json|text>   Output format (default: md)
  --max-content <chars>     Max chars per message (default: 500, 0=unlimited)
  --no-tools                Strip tool call analysis
  --stats                   Show only stats (no content)
  --json                    Shorthand for --format json
  --stdin                   Read from stdin
  -h, --help                Show this help`);
  process.exit(0);
}

const format = flags.format || 'md';
const opts = {
  maxContent: flags.maxContent ?? 500,
  noTools: flags.noTools || false,
};

async function run() {
  const inputs = flags.stdin
    ? [process.stdin]
    : positional.map(f => path.resolve(f));

  for (const input of inputs) {
    // Verify file exists and is a regular file
    if (typeof input === 'string') {
      if (!fs.existsSync(input)) {
        console.error(`File not found: ${input}`);
        process.exit(1);
      }
      if (!fs.statSync(input).isFile()) {
        console.error(`Not a file: ${input}`);
        continue;
      }
    }

    const data = await extractSession(input, opts);

    if (flags.stats) {
      const dur = data.durationMs ? `${Math.round(data.durationMs / 60000)}m` : '?';
      console.log(`${data.id || path.basename(String(input))}\t${data.messages} msgs\t${data.toolCalls} tools\t${dur}\t${data.decisions.length} decisions\t${data.errors.length} errors\t${data.files.length} files`);
      continue;
    }

    if (format === 'json') {
      console.log(JSON.stringify(data, null, 2));
    } else if (format === 'text') {
      console.log(formatText(data));
    } else {
      console.log(formatMarkdown(data));
    }

    // Separator for multiple files
    if (inputs.length > 1) console.log('\n---\n');
  }
}

run().catch(err => {
  console.error(err.message);
  process.exit(1);
});
