#!/usr/bin/env node
/* Serveur MCP MetaTrader 5 — 100% Node, sans dépendance, LECTURE SEULE.
 *
 * Lance un serveur MCP stdio (JSON-RPC 2.0, une ligne par message) qui expose
 * les données de marché exportées par l'EA mt5-node/SMCBridge.mq5 (fichiers
 * JSON dans le dossier commun de MetaTrader 5).
 *
 * Aucun ordre, aucune écriture : le serveur ne fait que lire des fichiers JSON.
 *
 * Variables d'environnement :
 *   MT5_FILES_DIR  dossier contenant les fichiers smc_*.json
 *                  (défaut : %APPDATA%\MetaQuotes\Terminal\Common\Files)
 *
 * Outil exposé : mt5_query
 *   { operation: 'copy_rates_from_pos', symbol: 'FX Vol 20',
 *     parameters: { timeframe: 'M5', start_pos: 0, count: 300 } }
 *   { operation: 'symbols_get' }
 *   { operation: 'symbol_info', symbol: 'FX Vol 20' }
 *
 * Fichiers lus : smc_<Symbole>_<TF>.json (export multi-périodes de l'EA
 * SMCBridge, ex. smc_FX_Vol_20_M5.json) et, par compatibilité, l'ancien
 * fichier mono-période smc_<Symbole>.json.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const readline = require('readline');

const DEFAULT_DIR = path.join(os.homedir(), 'AppData', 'Roaming', 'MetaQuotes',
  'Terminal', 'Common', 'Files');
const FILES_DIR = process.env.MT5_FILES_DIR || DEFAULT_DIR;
const SERVER_INFO = { name: 'smc-mt5-node', version: '1.0.0' };

function sanitizeSymbol(sym) {
  return String(sym).replace(/[^A-Za-z0-9]/g, '_');
}

function listFiles() {
  try {
    return fs.readdirSync(FILES_DIR).filter(f => /^smc_.*\.json$/.test(f));
  } catch (e) {
    return [];
  }
}

function readStem(stem) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(FILES_DIR, 'smc_' + stem + '.json'), 'utf8');
  } catch (e) {
    return null;
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

function readFile_(sym) {
  return readStem(sanitizeSymbol(sym));
}

/* Fichier de la paire symbole/période : smc_<Sym>_<TF>.json, sinon le fichier
   legacy mono-période smc_<Sym>.json si sa période correspond. */
function readFileTf(sym, tf) {
  const wantTf = tfNormalize(tf);
  const stem = sanitizeSymbol(sym);
  const d = readStem(stem + '_' + wantTf);
  if (d && Array.isArray(d.data)) return d;
  const legacy = readStem(stem);
  if (legacy && tfNormalize(legacy.timeframe) === wantTf && Array.isArray(legacy.data)) return legacy;
  return null;
}

/* Périodes réellement exportées pour un symbole (fichiers multi-TF + fichier legacy) */
function availableTfs(sym) {
  const stem = sanitizeSymbol(sym);
  const tfs = new Set();
  for (const f of listFiles()) {
    const m = f.match(/^smc_(.+)_([A-Z0-9]+)\.json$/);
    if (m && m[1] === stem) tfs.add(m[2]);
  }
  const legacy = readStem(stem);
  if (legacy && legacy.timeframe) tfs.add(tfNormalize(legacy.timeframe));
  return [...tfs];
}

function tfNormalize(tf) {
  return String(tf || '').trim().toUpperCase();
}

function handleMt5Query(args) {
  const op = args.operation;
  if (op === 'symbols_get') {
    const seen = new Map();
    for (const f of listFiles()) {
      const d = readFile_(f.replace(/^smc_/, '').replace(/\.json$/, '').replace(/_/g, ' '));
      if (d && d.symbol) seen.set(d.symbol, true);
    }
    return { data: [...seen.keys()].map(s => ({ symbol: s })) };
  }
  const symbol = args.symbol;
  if (!symbol) return { error: 'symbole requis pour ' + op };
  if (op === 'symbol_info') {
    const tfs = availableTfs(symbol);
    const legacy = readFile_(symbol);
    const updated = Math.max(0, ...listFiles()
      .filter(f => f.startsWith('smc_' + sanitizeSymbol(symbol)))
      .map(f => { const d = readFile_(f.replace(/^smc_/, '').replace(/\.json$/, '').replace(/_/g, ' ')); return (d && d.updated) || 0; }));
    return { data: { symbol: legacy && legacy.symbol || symbol,
                     timeframe: legacy && legacy.timeframe || (tfs[0] || ''),
                     timeframes: tfs, updated,
                     bars: legacy ? (legacy.data || []).length : 0 } };
  }
  if (!availableTfs(symbol).length) {
    return { error: "aucune donnée pour '" + symbol + "' dans " + FILES_DIR +
      " — vérifier que l'EA SMCBridge tourne dans le terminal MT5 et que le symbole est dans la liste" };
  }
  if (op === 'copy_rates_from_pos') {
    const p = args.parameters || {};
    const wantTf = tfNormalize(p.timeframe || 'M5');
    const d = readFileTf(symbol, wantTf);
    if (!d) {
      const tfs = availableTfs(symbol);
      return { error: "période '" + wantTf + "' non exportée pour '" + symbol +
        (tfs.length ? "' (disponibles : " + tfs.join(', ') + ") — ajuster InpTFs de l'EA SMCBridge"
                    : "' — aucune donnée exportée") };
    }
    const rates = Array.isArray(d.data) ? d.data : [];
    const count = Math.max(1, Math.min(Number(p.count) || 300, rates.length));
    const start = Math.max(0, Number(p.start_pos) || 0);
    const end = Math.max(0, rates.length - start);
    return { data: rates.slice(Math.max(0, end - count), end) };
  }
  return { error: "opération inconnue : '" + op + "' (supportées : copy_rates_from_pos, symbols_get, symbol_info)" };
}

const TOOLS = [{
  name: 'mt5_query',
  description: 'Données de marché MetaTrader 5 (LECTURE SEULE) : copy_rates_from_pos, symbols_get, symbol_info',
  inputSchema: {
    type: 'object',
    properties: {
      operation: { type: 'string' },
      symbol: { type: 'string' },
      parameters: { type: 'object' }
    },
    required: ['operation']
  }
}];

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function dispatch(msg) {
  const id = msg.id;
  const method = msg.method;
  if (method === 'initialize') {
    return { jsonrpc: '2.0', id, result: {
      protocolVersion: msg.params && msg.params.protocolVersion || '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO } };
  }
  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }
  if (method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  }
  if (method === 'tools/call') {
    const name = msg.params && msg.params.name;
    const args = (msg.params && msg.params.arguments) || {};
    if (name !== 'mt5_query') {
      return { jsonrpc: '2.0', id, result: { isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: "outil inconnu : '" + name + "'" }) }] } };
    }
    try {
      const out = handleMt5Query(args);
      if (out && out.error) {
        return { jsonrpc: '2.0', id, result: { isError: true,
          content: [{ type: 'text', text: JSON.stringify(out) }] } };
      }
      return { jsonrpc: '2.0', id, result: {
        content: [{ type: 'text', text: JSON.stringify(out) }] } };
    } catch (e) {
      return { jsonrpc: '2.0', id, result: { isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: String(e && e.message || e) }) }] } };
    }
  }
  if (id !== undefined) {
    return rpcError(id, -32601, 'méthode inconnue : ' + method);
  }
  return null; // notification : aucune réponse
}

function main() {
  const rl = readline.createInterface({ input: process.stdin, terminal: false });
  rl.on('line', line => {
    const s = line.trim();
    if (!s) return;
    let msg;
    try { msg = JSON.parse(s); } catch (e) { return; }
    const resp = dispatch(msg);
    if (resp) process.stdout.write(JSON.stringify(resp) + '\n');
  });
}

if (require.main === module) main();

module.exports = { sanitizeSymbol, handleMt5Query, dispatch, FILES_DIR, readFileTf, availableTfs };
