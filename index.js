/**
 * logslim — Extract signal from LLM session transcripts
 * Zero dependencies. Reads JSONL session files, outputs structured summaries.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');

/**
 * Parse a JSONL session file and extract high-signal content.
 * @param {string|NodeJS.ReadableStream} input - File path or readable stream
 * @param {object} opts
 * @param {string} opts.format - 'md' | 'json' | 'text' (default: 'md')
 * @param {string[]} opts.include - ['decisions','errors','files','commands','summary'] (default: all)
 * @param {number} opts.maxContent - Max chars per message (default: 500, 0=unlimited)
 * @param {boolean} opts.noTools - Strip tool calls/results (default: false)
 * @param {boolean} opts.stats - Include stats (default: false)
 * @returns {Promise<object>} Extracted data
 */
async function extractSession(input, opts = {}) {
  const {
    maxContent = 500,
    noTools = false,
  } = opts;

  const stream = typeof input === 'string'
    ? fs.createReadStream(input, 'utf8')
    : input;

  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

  const result = {
    id: null,
    model: null,
    started: null,
    messages: 0,
    toolCalls: 0,
    exchanges: [],   // key user/assistant exchanges (trimmed)
    errors: [],      // error messages
    files: new Set(), // files mentioned in tool calls
    commands: [],    // shell commands run
    decisions: [],   // extracted decision patterns
  };

  let lastRole = null;
  let firstTs = null;
  let lastTs = null;

  for await (const line of rl) {
    if (!line.trim()) continue;

    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }

    const { type } = record;

    if (type === 'session') {
      result.id = record.id;
      result.started = record.timestamp;
      continue;
    }

    if (type === 'model_change') {
      result.model = record.modelId;
      continue;
    }

    if (type !== 'message') continue;

    // Track timestamps from all records for accurate duration
    if (record.timestamp) {
      if (!firstTs) firstTs = record.timestamp;
      lastTs = record.timestamp;
    }

    const msg = record.message;
    if (!msg) continue;

    const role = msg.role;
    const content = extractContent(msg.content);

    if (role === 'toolResult') {
      result.toolCalls++;
      if (noTools) continue;

      // Extract file paths from tool results
      extractFiles(content, result.files);

      // Check for errors in tool output
      const errorMatch = content.match(/(?:error|Error|ERROR|failed|FAILED|exception|Exception)[:]\s*(.{0,200})/);
      if (errorMatch) {
        result.errors.push(errorMatch[0].slice(0, 300));
      }
      continue;
    }

    result.messages++;

    if (role === 'user') {
      // Extract commands from user messages (system exec results)
      const cmdMatches = content.match(/(?:exec|command|shell|bash|sh).*?[`"']([^`"']{5,100})[`"']/gi);
      if (cmdMatches) {
        for (const m of cmdMatches) {
          const cmd = m.match(/[`"']([^`"']+)[`"']/);
          if (cmd) result.commands.push(cmd[1]);
        }
      }
    }

    if (role === 'assistant') {
      // Extract decisions (patterns: "chose to", "decided", "going with", "skipping", "will use")
      const decisionPatterns = [
        /(?:chose|decided|choosing|deciding|going with|picked|selecting|will use|skipping|moving to)\s+(.{10,150})/gi,
        /(?:decision|conclusion|verdict)[:]\s*(.{10,150})/gi,
      ];
      for (const pat of decisionPatterns) {
        let m;
        while ((m = pat.exec(content)) !== null) {
          result.decisions.push(m[0].trim().slice(0, 200));
        }
      }

      // Extract commands from assistant tool_use blocks
      extractCommands(msg.content, result.commands, result.files);
    }

    // Keep trimmed exchanges between user and assistant
    if ((role === 'user' || role === 'assistant') && content.length > 10) {
      const trimmed = maxContent > 0 ? content.slice(0, maxContent) : content;
      // Avoid consecutive same-role entries
      if (role !== lastRole) {
        result.exchanges.push({ role, text: trimmed, ts: record.timestamp });
        lastRole = role;
      }
    }
  }

  // Deduplicate
  result.files = [...result.files];
  result.commands = [...new Set(result.commands)];
  result.decisions = [...new Set(result.decisions)];
  result.errors = [...new Set(result.errors)];

  // Calculate duration from all message timestamps
  if (firstTs && lastTs) {
    result.durationMs = new Date(lastTs) - new Date(firstTs);
  }

  return result;
}

/**
 * Extract text content from message content (handles string and array formats)
 */
function extractContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter(b => b.type === 'text')
      .map(b => b.text || '')
      .join('\n');
  }
  return String(content || '');
}

/**
 * Extract commands from assistant content blocks (tool_use)
 */
function extractCommands(content, commands, files) {
  if (!Array.isArray(content)) return;
  for (const block of content) {
    if (block.type === 'tool_use') {
      const input = block.input || {};
      // Exec tool
      if (block.name === 'exec' && input.command) {
        commands.push(input.command.slice(0, 200));
      }
      // Read/Write/Edit tools — track files
      if (['Read', 'read', 'Write', 'write', 'Edit', 'edit'].includes(block.name)) {
        const fp = input.file_path || input.path;
        if (fp) files.add(fp);
      }
    }
  }
}

/**
 * Extract file paths from text content
 */
function extractFiles(text, files) {
  // Match common file path patterns
  const pathMatches = text.match(/(?:\/[\w./-]+\.(?:js|ts|md|json|sh|py|rs|toml|yml|yaml|css|html|txt|jsonl|log))/g);
  if (pathMatches) {
    for (const p of pathMatches) {
      if (p.length > 5 && p.length < 200) files.add(p);
    }
  }
}

/**
 * Format extracted data as markdown
 */
function formatMarkdown(data) {
  const lines = [];
  const dur = data.durationMs ? formatDuration(data.durationMs) : 'unknown';

  lines.push(`# Session: ${data.id || 'unknown'}`);
  lines.push(`**Started:** ${formatTs(data.started)} | **Duration:** ${dur} | **Messages:** ${data.messages} | **Tool calls:** ${data.toolCalls} | **Model:** ${data.model || 'unknown'}`);
  lines.push('');

  if (data.decisions.length > 0) {
    lines.push('## Decisions');
    for (const d of data.decisions) lines.push(`- ${d}`);
    lines.push('');
  }

  if (data.errors.length > 0) {
    lines.push('## Errors');
    for (const e of data.errors) lines.push(`- ${e}`);
    lines.push('');
  }

  if (data.files.length > 0) {
    lines.push('## Files Touched');
    for (const f of data.files) lines.push(`- ${f}`);
    lines.push('');
  }

  if (data.commands.length > 0) {
    lines.push('## Commands Run');
    for (const c of data.commands.slice(0, 30)) lines.push(`- \`${c}\``);
    if (data.commands.length > 30) lines.push(`- ... and ${data.commands.length - 30} more`);
    lines.push('');
  }

  if (data.exchanges.length > 0) {
    lines.push('## Key Exchanges');
    // Show first 3 and last 2 exchanges to capture beginning and end
    const shown = data.exchanges.length <= 8
      ? data.exchanges
      : [...data.exchanges.slice(0, 3), null, ...data.exchanges.slice(-2)];
    for (const ex of shown) {
      if (!ex) {
        lines.push(`\n*... ${data.exchanges.length - 5} more exchanges ...*\n`);
        continue;
      }
      const label = ex.role === 'user' ? '**user**' : '**assistant**';
      const text = ex.text.length > 300 ? ex.text.slice(0, 300) + '...' : ex.text;
      lines.push(`> ${label}: ${text.replace(/\n/g, '\n> ')}`);
      lines.push('');
    }
  }

  return lines.join('\n');
}

/**
 * Format extracted data as plain text
 */
function formatText(data) {
  const lines = [];
  const dur = data.durationMs ? formatDuration(data.durationMs) : '?';

  lines.push(`Session ${data.id || '?'} | ${formatTs(data.started)} | ${dur} | ${data.messages} msgs | ${data.model || '?'}`);
  lines.push('---');

  if (data.decisions.length) {
    lines.push('DECISIONS:');
    data.decisions.forEach(d => lines.push(`  • ${d}`));
  }
  if (data.errors.length) {
    lines.push('ERRORS:');
    data.errors.forEach(e => lines.push(`  ✗ ${e}`));
  }
  if (data.commands.length) {
    lines.push('COMMANDS:');
    data.commands.slice(0, 20).forEach(c => lines.push(`  $ ${c}`));
  }
  if (data.files.length) {
    lines.push('FILES:');
    data.files.forEach(f => lines.push(`  → ${f}`));
  }

  return lines.join('\n');
}

function formatTs(ts) {
  if (!ts) return 'unknown';
  try {
    return new Date(ts).toISOString().replace('T', ' ').slice(0, 16);
  } catch {
    return String(ts);
  }
}

function formatDuration(ms) {
  if (ms < 60000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3600000) return `${Math.round(ms / 60000)}m`;
  return `${(ms / 3600000).toFixed(1)}h`;
}

module.exports = { extractSession, formatMarkdown, formatText };
