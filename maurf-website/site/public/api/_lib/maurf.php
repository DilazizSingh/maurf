<?php
// Shared code for Maurf's anonymous usage analytics (api/collect.php, api/download.php,
// admin/analytics/). The settings live outside the web root: ~/maurf-private/analytics.php
// (template: maurf-website/site/server/analytics.config.example.php; SETUP.md, section 12).
if (!defined('MAURF_ANALYTICS')) {
    http_response_code(404);
    exit;
}

const MAURF_SCHEMA_VERSION = 1;

/** Event names the app sends (src-tauri/src/modules/telemetry.rs). */
const MAURF_EVENTS = [
    'app_started', 'heartbeat', 'app_closed', 'agent_run', 'specialist_picked',
    'firmware_tool', 'diff_review', 'cli_agent_started', 'tokens',
];
/** Feature events shown under "Top features", with the property that splits them. */
const MAURF_FEATURES = [
    'agent_run' => 'mode',
    'specialist_picked' => 'role',
    'firmware_tool' => 'tool',
    'diff_review' => 'action',
    'cli_agent_started' => 'agent',
];

function maurf_config(): ?array
{
    static $config = false;
    if ($config === false) {
        $file = dirname(__DIR__, 3) . '/maurf-private/analytics.php';
        $config = is_readable($file) ? require $file : null;
        if (!is_array($config) || ($config['db_name'] ?? '') === '' || ($config['db_user'] ?? '') === '') {
            $config = null;
        }
    }
    return $config;
}

function maurf_db(): PDO
{
    static $pdo = null;
    if ($pdo === null) {
        $c = maurf_config();
        $dsn = sprintf('mysql:host=%s;dbname=%s;charset=utf8mb4', $c['db_host'] ?? 'localhost', $c['db_name']);
        $pdo = new PDO($dsn, $c['db_user'], $c['db_pass'] ?? '', [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
            PDO::ATTR_EMULATE_PREPARES => false,
            PDO::ATTR_TIMEOUT => 5,
        ]);
        $pdo->exec("SET time_zone = '+00:00'");
    }
    return $pdo;
}

/** Creates the tables once; later versions add their changes here. */
function maurf_schema(): void
{
    $db = maurf_db();
    $db->exec('CREATE TABLE IF NOT EXISTS meta (k VARCHAR(32) NOT NULL PRIMARY KEY, v TEXT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    $have = $db->query("SELECT v FROM meta WHERE k = 'schema'")->fetchColumn();
    if ((int) $have >= MAURF_SCHEMA_VERSION) {
        return;
    }
    $db->exec('CREATE TABLE IF NOT EXISTS installs (
        install_id CHAR(32) NOT NULL PRIMARY KEY,
        first_seen DATETIME NOT NULL,
        last_seen DATETIME NOT NULL,
        app_version VARCHAR(32) NOT NULL,
        os VARCHAR(16) NOT NULL,
        os_version VARCHAR(16) NOT NULL DEFAULT \'\',
        arch VARCHAR(16) NOT NULL,
        KEY first_seen (first_seen),
        KEY last_seen (last_seen)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    $db->exec('CREATE TABLE IF NOT EXISTS sessions (
        session_id CHAR(32) NOT NULL PRIMARY KEY,
        install_id CHAR(32) NOT NULL,
        app_version VARCHAR(32) NOT NULL,
        started_at DATETIME NOT NULL,
        last_heartbeat DATETIME NOT NULL,
        ended_at DATETIME NULL,
        duration_seconds INT UNSIGNED NOT NULL DEFAULT 0,
        KEY install (install_id),
        KEY started (started_at),
        KEY heartbeat (last_heartbeat)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    $db->exec('CREATE TABLE IF NOT EXISTS events (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        event_id CHAR(32) NOT NULL,
        install_id CHAR(32) NOT NULL,
        session_id CHAR(32) NOT NULL,
        name VARCHAR(32) NOT NULL,
        props JSON NULL,
        created_at DATETIME NOT NULL,
        UNIQUE KEY event_id (event_id),
        KEY name_time (name, created_at),
        KEY created (created_at),
        KEY install (install_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    // Summed from `tokens` events, so totals outlive the 12-month cleanup of raw events.
    $db->exec('CREATE TABLE IF NOT EXISTS token_usage (
        day DATE NOT NULL,
        provider VARCHAR(24) NOT NULL,
        model VARCHAR(96) NOT NULL,
        requests BIGINT UNSIGNED NOT NULL DEFAULT 0,
        input_tokens BIGINT UNSIGNED NOT NULL DEFAULT 0,
        output_tokens BIGINT UNSIGNED NOT NULL DEFAULT 0,
        cached_tokens BIGINT UNSIGNED NOT NULL DEFAULT 0,
        PRIMARY KEY (day, provider, model),
        KEY model (provider, model)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    $db->exec('CREATE TABLE IF NOT EXISTS downloads (
        day DATE NOT NULL,
        version VARCHAR(32) NOT NULL,
        kind VARCHAR(16) NOT NULL,
        hits INT UNSIGNED NOT NULL DEFAULT 0,
        PRIMARY KEY (day, version, kind)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    $db->exec('CREATE TABLE IF NOT EXISTS rate_limits (
        bucket CHAR(64) NOT NULL PRIMARY KEY,
        window_start INT UNSIGNED NOT NULL,
        hits INT UNSIGNED NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
    $db->prepare("REPLACE INTO meta (k, v) VALUES ('schema', ?)")->execute([(string) MAURF_SCHEMA_VERSION]);
}

/**
 * Counts a hit for `$key` and says whether it is within `$limit` per `$window` seconds.
 * Keys are hashed with the server's salt: no install id or IP is stored in clear here.
 */
function maurf_allow(string $kind, string $key, int $limit, int $window): bool
{
    $salt = maurf_config()['salt'] ?? '';
    $bucket = hash('sha256', $salt . '|' . $kind . '|' . $key);
    $now = time();
    $db = maurf_db();
    $db->prepare('INSERT INTO rate_limits (bucket, window_start, hits) VALUES (?, ?, 1)
        ON DUPLICATE KEY UPDATE
            hits = IF(window_start <= ?, 1, hits + 1),
            window_start = IF(window_start <= ?, VALUES(window_start), window_start)')
        ->execute([$bucket, $now, $now - $window, $now - $window]);
    $q = $db->prepare('SELECT hits FROM rate_limits WHERE bucket = ?');
    $q->execute([$bucket]);
    return (int) $q->fetchColumn() <= $limit;
}

/** The client's address, only to key rate limits (hashed, never stored as is). */
function maurf_ip(): string
{
    return (string) ($_SERVER['REMOTE_ADDR'] ?? '');
}

/**
 * Daily housekeeping, run by an occasional request instead of cron (the host has none):
 * raw events older than 12 months and stale rate-limit rows go. Sessions, installs and
 * token totals stay; they hold no event details.
 */
function maurf_cleanup(): void
{
    $db = maurf_db();
    $last = (int) $db->query("SELECT v FROM meta WHERE k = 'cleanup'")->fetchColumn();
    if ($last > time() - 86400) {
        return;
    }
    $db->prepare("REPLACE INTO meta (k, v) VALUES ('cleanup', ?)")->execute([(string) time()]);
    $db->exec('DELETE FROM events WHERE created_at < UTC_TIMESTAMP() - INTERVAL 12 MONTH LIMIT 20000');
    $db->prepare('DELETE FROM rate_limits WHERE window_start < ?')->execute([time() - 86400]);
}

function maurf_json(int $status, array $body = []): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Robots-Tag: noindex');
    echo $body ? json_encode($body) : '{}';
    exit;
}
