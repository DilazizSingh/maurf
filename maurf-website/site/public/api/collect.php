<?php
// POST /api/collect: anonymous usage events from the Maurf app (src-tauri/src/modules/telemetry.rs).
// Only known events with known properties are stored; everything else is refused.
define('MAURF_ANALYTICS', true);
require __DIR__ . '/_lib/maurf.php';

const MAX_BODY = 65536;
const MAX_EVENTS = 100;
/** Requests per install, and per address, in 10 minutes (the app sends about 2). */
const PER_INSTALL = 30;
const PER_ADDRESS = 300;

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    header('Allow: POST');
    maurf_json(405, ['error' => 'POST only']);
}
if (maurf_config() === null) {
    maurf_json(503, ['error' => 'not configured']);
}
$length = (int) ($_SERVER['CONTENT_LENGTH'] ?? 0);
if ($length <= 0 || $length > MAX_BODY) {
    maurf_json(413, ['error' => 'size']);
}
$raw = file_get_contents('php://input', false, null, 0, MAX_BODY + 1);
$body = is_string($raw) && strlen($raw) <= MAX_BODY ? json_decode($raw, true, 8) : null;
if (!is_array($body)) {
    maurf_json(400, ['error' => 'json']);
}

$hex = '/^[0-9a-f]{32}$/';
$install = $body['install'] ?? '';
$app = $body['app'] ?? '';
$os = $body['os'] ?? '';
$osVersion = (string) ($body['osVersion'] ?? '');
$arch = $body['arch'] ?? '';
$events = $body['events'] ?? null;
if (!is_string($install) || !preg_match($hex, $install)
    || !is_string($app) || !preg_match('/^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.]{1,20})?$/', $app)
    || !in_array($os, ['macos', 'windows', 'linux'], true)
    || !preg_match('/^\d{0,4}$/', $osVersion)
    || !in_array($arch, ['x86_64', 'aarch64'], true)
    || !is_array($events) || count($events) === 0 || count($events) > MAX_EVENTS) {
    maurf_json(400, ['error' => 'envelope']);
}

/** Property rules per event: a list of allowed words, or ['int', max]. */
$rules = [
    'app_started' => [],
    'heartbeat' => [],
    'app_closed' => ['duration' => ['int', 30 * 86400]],
    'agent_run' => [
        'mode' => ['ask', 'plan', 'agent', 'debug'],
        'role' => ['coder', 'architect', 'reviewer', 'security', 'designer', 'frontend', 'backend', 'testing', 'custom', 'none'],
    ],
    'specialist_picked' => [
        'role' => ['coder', 'architect', 'reviewer', 'security', 'designer', 'frontend', 'backend', 'testing', 'custom', 'none'],
    ],
    'firmware_tool' => ['tool' => ['verify', 'upload', 'serial_monitor']],
    'diff_review' => ['action' => ['accept', 'reject'], 'files' => ['int', 1000]],
    'cli_agent_started' => ['agent' => ['claude', 'codex', 'gemini', 'aider', 'opencode', 'pi', 'grok', 'custom']],
    'tokens' => [
        'provider' => ['re', '/^[a-z0-9-]{1,24}$/'],
        'model' => ['re', '#^[A-Za-z0-9._:/@+-]{1,96}$#'],
        'requests' => ['int', 1000000],
        'input' => ['int', 10000000000],
        'output' => ['int', 10000000000],
        'cached' => ['int', 10000000000],
    ],
];

$now = time();
$clean = [];
foreach ($events as $e) {
    // An event this server doesn't know (an unknown name, or a property outside its rules)
    // is dropped on its own, so it never costs the rest of the batch.
    if (!is_array($e)) {
        continue;
    }
    $name = $e['name'] ?? '';
    $id = $e['id'] ?? '';
    $session = $e['session'] ?? '';
    $ts = $e['ts'] ?? null;
    $props = $e['props'] ?? [];
    if (!is_string($name) || !isset($rules[$name]) || !is_string($id) || !preg_match($hex, $id)
        || !is_string($session) || !preg_match($hex, $session)
        || !is_int($ts) || $ts < $now - 45 * 86400 || $ts > $now + 86400 || !is_array($props)) {
        continue;
    }
    $out = [];
    foreach ($props as $key => $value) {
        $rule = $rules[$name][$key] ?? null;
        $ok = $rule !== null && (
            ($rule[0] === 'int' && is_int($value) && $value >= 0 && $value <= $rule[1])
            || ($rule[0] === 're' && is_string($value) && preg_match($rule[1], $value))
            || (!in_array($rule[0], ['int', 're'], true) && in_array($value, $rule, true))
        );
        if (!$ok) {
            continue 2;
        }
        $out[$key] = $value;
    }
    $clean[] = ['id' => $id, 'session' => $session, 'name' => $name, 'ts' => $ts, 'props' => $out];
}

if (!$clean) {
    maurf_json(400, ['error' => 'no valid events']);
}

try {
    try {
        $limited = !maurf_allow('install', $install, PER_INSTALL, 600) || !maurf_allow('ip', maurf_ip(), PER_ADDRESS, 600);
    } catch (PDOException $e) {
        // First request ever: the tables don't exist yet.
        maurf_schema();
        $limited = !maurf_allow('install', $install, PER_INSTALL, 600) || !maurf_allow('ip', maurf_ip(), PER_ADDRESS, 600);
    }
    if ($limited) {
        header('Retry-After: 600');
        maurf_json(429, ['error' => 'slow down']);
    }
    maurf_schema();
    $db = maurf_db();
    $db->beginTransaction();

    $db->prepare('INSERT INTO installs (install_id, first_seen, last_seen, app_version, os, os_version, arch)
        VALUES (?, UTC_TIMESTAMP(), UTC_TIMESTAMP(), ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE last_seen = UTC_TIMESTAMP(), app_version = VALUES(app_version),
            os = VALUES(os), os_version = VALUES(os_version), arch = VALUES(arch)')
        ->execute([$install, $app, $os, $osVersion, $arch]);

    $insertEvent = $db->prepare('INSERT IGNORE INTO events (event_id, install_id, session_id, name, props, created_at)
        VALUES (?, ?, ?, ?, ?, FROM_UNIXTIME(?))');
    // A session belongs to the install that opened it; another install can't move it.
    $touchSession = $db->prepare('INSERT INTO sessions (session_id, install_id, app_version, started_at, last_heartbeat)
        VALUES (?, ?, ?, FROM_UNIXTIME(?), FROM_UNIXTIME(?))
        ON DUPLICATE KEY UPDATE
            started_at = IF(install_id = VALUES(install_id), LEAST(started_at, VALUES(started_at)), started_at),
            last_heartbeat = IF(install_id = VALUES(install_id), GREATEST(last_heartbeat, VALUES(last_heartbeat)), last_heartbeat),
            duration_seconds = IF(install_id = VALUES(install_id) AND ended_at IS NULL,
                TIMESTAMPDIFF(SECOND, started_at, last_heartbeat), duration_seconds)');
    $closeSession = $db->prepare('UPDATE sessions SET ended_at = FROM_UNIXTIME(?), last_heartbeat = GREATEST(last_heartbeat, FROM_UNIXTIME(?)),
            duration_seconds = ? WHERE session_id = ? AND install_id = ?');
    $addTokens = $db->prepare('INSERT INTO token_usage (day, provider, model, requests, input_tokens, output_tokens, cached_tokens)
        VALUES (DATE(FROM_UNIXTIME(?)), ?, ?, ?, ?, ?, ?)
        ON DUPLICATE KEY UPDATE requests = requests + VALUES(requests), input_tokens = input_tokens + VALUES(input_tokens),
            output_tokens = output_tokens + VALUES(output_tokens), cached_tokens = cached_tokens + VALUES(cached_tokens)');

    foreach ($clean as $e) {
        $insertEvent->execute([$e['id'], $install, $e['session'], $e['name'], $e['props'] ? json_encode($e['props']) : null, $e['ts']]);
        // A retried batch: this event was stored already, so it must not count twice.
        if ($insertEvent->rowCount() === 0) {
            continue;
        }
        $touchSession->execute([$e['session'], $install, $app, $e['ts'], $e['ts']]);
        if ($e['name'] === 'app_closed') {
            $duration = (int) ($e['props']['duration'] ?? 0);
            $closeSession->execute([$e['ts'], $e['ts'], $duration, $e['session'], $install]);
        } elseif ($e['name'] === 'tokens') {
            $p = $e['props'];
            $addTokens->execute([$e['ts'], $p['provider'] ?? 'other', $p['model'] ?? 'other', $p['requests'] ?? 0,
                $p['input'] ?? 0, $p['output'] ?? 0, $p['cached'] ?? 0]);
        }
    }
    $db->commit();
    if (random_int(1, 50) === 1) {
        maurf_cleanup();
    }
} catch (Throwable $e) {
    if (isset($db) && $db->inTransaction()) {
        $db->rollBack();
    }
    error_log('maurf collect: ' . $e->getMessage());
    maurf_json(500, ['error' => 'server']);
}

http_response_code(204);
header('Cache-Control: no-store');
