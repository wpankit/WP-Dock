import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type {
  SerializedKey,
  SerializedKind,
  SerializedQuery,
  SerializedRef,
  SerializedValue,
  ToolChange,
} from '../../shared/types'
import { dataPath } from '../paths'
import type { SiteManager } from '../sites'
import { checkName, onSite, toolCheckpoint, wpOk } from './common'
import type { Site } from '../../shared/types'

/**
 * T2: read and edit PHP-serialized options and meta as JSON. A small PHP file runs inside WordPress
 * through `wp eval-file`, with its request passed as one base64 JSON argument (so nothing in it is
 * read as a WP-CLI option or as PHP code). Values are unserialized with allowed_classes=false, so no
 * plugin class is ever woken up; values holding objects are shown but can't be saved from here.
 */

const KINDS: SerializedKind[] = ['option', 'post', 'user', 'term', 'comment']
const MARK = 'WPDOCK_JSON:'

const HELPER = `<?php
// WP Dock: Serialized data tool. Written by the app; safe to delete.
$req = json_decode(base64_decode($args[0] ?? ''), true);
if (!is_array($req)) { echo "${MARK}" . json_encode(['error' => 'Bad request']); return; }
global $wpdb;
function wpdock_has_objects($v) {
  if (is_object($v)) return true;
  if (is_array($v)) foreach ($v as $x) if (wpdock_has_objects($x)) return true;
  return false;
}
function wpdock_decode($raw) {
  if (!is_string($raw) || !is_serialized($raw)) return [$raw, false, false];
  $v = @unserialize(trim($raw), ['allowed_classes' => false]);
  if ($v === false && trim($raw) !== 'b:0;') return [$raw, false, false];
  return [$v, true, wpdock_has_objects($v)];
}
function wpdock_json($v) {
  return json_encode($v, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PARTIAL_OUTPUT_ON_ERROR);
}
function wpdock_meta($kind) {
  $table = _get_meta_table($kind);
  if (!$table) throw new Exception('Unknown meta type');
  return [$table, sanitize_key($kind . '_id')];
}
$out = [];
try {
  switch ($req['mode']) {
    case 'get':
      if ($req['kind'] === 'option') {
        $rows = $wpdb->get_col($wpdb->prepare("SELECT option_value FROM {$wpdb->options} WHERE option_name = %s", $req['name']));
      } else {
        [$table, $col] = wpdock_meta($req['kind']);
        $rows = $wpdb->get_col($wpdb->prepare("SELECT meta_value FROM {$table} WHERE {$col} = %d AND meta_key = %s ORDER BY meta_id", (int) $req['id'], $req['name']));
      }
      if (!$rows) { $out = ['exists' => false, 'raw' => '', 'serialized' => false, 'json' => '', 'hasObjects' => false, 'rows' => 0]; break; }
      [$v, $ser, $obj] = wpdock_decode($rows[0]);
      $out = ['exists' => true, 'raw' => $rows[0], 'serialized' => $ser, 'json' => wpdock_json($v), 'hasObjects' => $obj, 'rows' => count($rows)];
      break;
    case 'set':
      $v = json_decode($req['json'], true);
      if (json_last_error() !== JSON_ERROR_NONE) throw new Exception('That is not valid JSON: ' . json_last_error_msg());
      if ($req['kind'] === 'option') {
        if (get_option($req['name'], null) === null && !$wpdb->get_var($wpdb->prepare("SELECT COUNT(*) FROM {$wpdb->options} WHERE option_name = %s", $req['name']))) throw new Exception('That option does not exist');
        update_option($req['name'], $v);
      } else {
        update_metadata($req['kind'], (int) $req['id'], wp_slash($req['name']), wp_slash($v));
      }
      $out = ['ok' => true];
      break;
    case 'find':
      $like = '%' . $wpdb->esc_like($req['search']) . '%';
      if ($req['kind'] === 'option') {
        $rows = $wpdb->get_results($wpdb->prepare("SELECT option_name AS name, option_value AS v FROM {$wpdb->options} WHERE option_name LIKE %s AND option_name NOT LIKE %s ORDER BY option_name LIMIT 60", $like, $wpdb->esc_like('_transient') . '%'), ARRAY_A);
      } else {
        [$table, $col] = wpdock_meta($req['kind']);
        $rows = $wpdb->get_results($wpdb->prepare("SELECT meta_key AS name, meta_value AS v FROM {$table} WHERE {$col} = %d AND meta_key LIKE %s ORDER BY meta_key LIMIT 200", (int) $req['id'], $like), ARRAY_A);
      }
      $out = array_map(fn($r) => ['name' => $r['name'], 'size' => strlen((string) $r['v']), 'serialized' => is_serialized((string) $r['v'])], $rows);
      break;
    case 'decode':
      [$v, $ser, $obj] = wpdock_decode($req['text']);
      if (!$ser) throw new Exception('That is not PHP serialized data');
      $out = ['json' => wpdock_json($v), 'hasObjects' => $obj];
      break;
    case 'encode':
      $v = json_decode($req['text'], true);
      if (json_last_error() !== JSON_ERROR_NONE) throw new Exception('That is not valid JSON: ' . json_last_error_msg());
      $out = ['text' => serialize($v)];
      break;
    default:
      throw new Exception('Unknown request');
  }
} catch (Throwable $e) {
  $out = ['error' => $e->getMessage()];
}
echo "\\n${MARK}" . json_encode($out, JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR) . "\\n";
`

function helperFile(): string {
  const file = dataPath('tools', 'wpdock-serialized.php')
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, HELPER)
  return file
}

async function call<T>(site: Site, req: Record<string, unknown>): Promise<T> {
  const arg = Buffer.from(JSON.stringify(req)).toString('base64')
  // Plugins load as on a normal page, so their options and meta read the way they do in wp-admin.
  const res = await wpOk(site, ['eval-file'], { args: [helperFile(), arg], timeoutMs: 60_000 })
  const line = res.stdout.split('\n').find((l) => l.startsWith(MARK))
  if (!line) throw new Error('WordPress gave no answer')
  const out = JSON.parse(line.slice(MARK.length)) as T & { error?: string }
  if (out && typeof out === 'object' && 'error' in out && out.error) throw new Error(out.error)
  return out
}

function checkRef(ref: SerializedRef): SerializedRef {
  if (!KINDS.includes(ref?.kind)) throw new Error('Choose an option, or post, user, term or comment meta')
  const name = checkName(ref.name, ref.kind === 'option' ? 'an option name' : 'a meta key')
  if (ref.kind === 'option') return { kind: 'option', name }
  const id = Number(ref.id)
  if (!Number.isInteger(id) || id <= 0) throw new Error(`Enter the ${ref.kind}'s ID`)
  return { kind: ref.kind, name, id }
}

export function readSerialized(m: SiteManager, siteId: string, ref: SerializedRef): Promise<SerializedValue> {
  const r = checkRef(ref)
  return onSite(m, siteId, (site) => call<SerializedValue>(site, { mode: 'get', ...r }))
}

export function writeSerialized(m: SiteManager, siteId: string, ref: SerializedRef, json: string): Promise<ToolChange> {
  const r = checkRef(ref)
  try {
    JSON.parse(String(json))
  } catch (err) {
    return Promise.reject(new Error(`That is not valid JSON: ${(err as Error).message}`))
  }
  return onSite(m, siteId, (site) =>
    m.tasks.run(siteId, `Saving ${r.kind === 'option' ? 'option' : `${r.kind} meta`} ${r.name}`, async (task) => {
      const current = await call<SerializedValue>(site, { mode: 'get', ...r })
      if (!current.exists) throw new Error(`${r.name} doesn't exist`)
      if (current.hasObjects)
        throw new Error('This value holds PHP objects, which would be lost; it can only be read here')
      const checkpoint = await toolCheckpoint(m, site, 'Before editing serialized data', task)
      await call(site, { mode: 'set', ...r, json: String(json) })
      await wpOk(site, ['cache', 'flush']).catch(() => {})
      task.log('Saved')
      return { checkpoint, message: `Saved ${r.name}` }
    }),
  )
}

export function findSerialized(m: SiteManager, siteId: string, q: SerializedQuery): Promise<SerializedKey[]> {
  if (!KINDS.includes(q?.kind)) return Promise.reject(new Error('Unknown kind'))
  const search = String(q.search ?? '').slice(0, 191)
  const id = Number(q.id)
  if (q.kind !== 'option' && (!Number.isInteger(id) || id <= 0))
    return Promise.reject(new Error(`Enter the ${q.kind}'s ID`))
  return onSite(m, siteId, (site) => call<SerializedKey[]>(site, { mode: 'find', kind: q.kind, search, id }))
}

export async function convertSerialized(
  m: SiteManager,
  siteId: string,
  mode: 'decode' | 'encode',
  text: string,
): Promise<string> {
  if (mode !== 'decode' && mode !== 'encode') throw new Error('Unknown mode')
  if (String(text).length > 2_000_000) throw new Error('That text is too long (2 MB at most)')
  const out = await onSite(m, siteId, (site) =>
    call<{ json?: string; text?: string; hasObjects?: boolean }>(site, { mode, text: String(text) }),
  )
  return mode === 'decode' ? (out.json ?? '') : (out.text ?? '')
}
