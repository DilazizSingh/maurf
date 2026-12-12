<?php
// /admin/analytics/: the usage dashboard, behind a login. Numbers come from the tables
// api/collect.php and api/download.php fill, plus GitHub's release download counts.
define('MAURF_ANALYTICS', true);
require dirname(__DIR__, 2) . '/api/_lib/maurf.php';

header('Cache-Control: no-store');
header('X-Robots-Tag: noindex, nofollow');
header('Referrer-Policy: no-referrer');
header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");

function h($v): string
{
    return htmlspecialchars((string) $v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function page(string $title, string $body): void
{
    echo '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        . '<meta name="robots" content="noindex,nofollow"><title>' . h($title) . '</title><style>' . STYLE . '</style></head><body>'
        . $body . '</body></html>';
    exit;
}

const STYLE = <<<'CSS'
:root{color-scheme:dark;--bg:#0d0f0c;--pane:#131411;--card:#1b1c19;--line:#2f312c;--fg:#eff1ed;--muted:#b4b7b0;--lime:#c1ff71;--coral:#f28583}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 Inter,ui-sans-serif,system-ui,sans-serif}
main{max-width:1180px;margin:0 auto;padding:28px 20px 60px}h1{font-size:20px;margin:0}h2{font-size:14px;margin:0 0 10px;color:var(--muted);font-weight:600}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:22px}
.grid{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));margin-bottom:22px}
.cols{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(340px,1fr));margin-bottom:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.stat b{display:block;font-size:24px;font-weight:650;font-variant-numeric:tabular-nums}.stat span{color:var(--muted);font-size:12px}
.live b{color:var(--lime)}table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
td,th{padding:5px 6px;border-bottom:1px solid var(--line);text-align:left;font-size:13px}th{color:var(--muted);font-weight:500}td.n,th.n{text-align:right}
.bar{height:6px;border-radius:3px;background:var(--lime);opacity:.8}.muted{color:var(--muted);font-size:12px}
form.login{max-width:340px;margin:12vh auto;display:flex;flex-direction:column;gap:10px}
input{background:var(--pane);border:1px solid var(--line);color:var(--fg);border-radius:6px;padding:9px 10px;font:inherit}
button{background:var(--lime);color:#151e09;border:0;border-radius:6px;padding:9px 12px;font:inherit;font-weight:600;cursor:pointer}
button.ghost{background:transparent;color:var(--muted);border:1px solid var(--line)}.error{color:var(--coral)}svg{display:block;width:100%;height:auto}
CSS;

$config = maurf_config();
if ($config === null) {
    page('Maurf analytics', '<main><h1>Maurf analytics is not set up yet</h1><p class="muted">Fill in ~/maurf-private/analytics.php on the server (SETUP.md, section 12).</p></main>');
}

session_name('maurf_admin');
session_set_cookie_params(['lifetime' => 0, 'path' => '/admin/analytics/', 'secure' => true, 'httponly' => true, 'samesite' => 'Strict']);
session_start();
if (empty($_SESSION['csrf'])) {
    $_SESSION['csrf'] = bin2hex(random_bytes(16));
}
$csrf = $_SESSION['csrf'];
$post = ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST';
$tokenOk = $post && hash_equals($csrf, (string) ($_POST['csrf'] ?? ''));

if ($post && $tokenOk && isset($_POST['logout'])) {
    $_SESSION = [];
    session_destroy();
    header('Location: ./', true, 303);
    exit;
}

$error = '';
if (empty($_SESSION['admin'])) {
    $password = (string) ($config['admin_password'] ?? '');
    if ($post && $tokenOk && isset($_POST['user'], $_POST['password'])) {
        try {
            maurf_schema();
            $allowed = maurf_allow('login', maurf_ip(), 5, 900);
        } catch (Throwable $e) {
            $allowed = false;
            error_log('maurf dashboard: ' . $e->getMessage());
        }
        if (!$allowed) {
            $error = 'Too many attempts. Try again in 15 minutes.';
        } elseif (strlen($password) < 12) {
            $error = 'Set admin_password (12 characters or more) in ~/maurf-private/analytics.php first.';
        } elseif (hash_equals((string) ($config['admin_user'] ?? 'admin'), (string) $_POST['user'])
            && hash_equals($password, (string) $_POST['password'])) {
            session_regenerate_id(true);
            $_SESSION['admin'] = true;
            header('Location: ./', true, 303);
            exit;
        } else {
            $error = 'Wrong user name or password.';
        }
    }
    page('Sign in · Maurf analytics', '<form class="login" method="post"><h1>Maurf analytics</h1>'
        . ($error ? '<p class="error">' . h($error) . '</p>' : '')
        . '<input type="hidden" name="csrf" value="' . h($csrf) . '">'
        . '<label class="muted" for="u">User name</label><input id="u" name="user" autocomplete="username" required>'
        . '<label class="muted" for="p">Password</label><input id="p" type="password" name="password" autocomplete="current-password" required>'
        . '<button type="submit">Sign in</button></form>');
}

// ---- data -------------------------------------------------------------------------------

try {
    maurf_schema();
    $db = maurf_db();
    $one = fn (string $sql) => $db->query($sql)->fetchColumn();
    $all = function (string $sql, array $args = []) use ($db): array {
        $q = $db->prepare($sql);
        $q->execute($args);
        return $q->fetchAll();
    };

    $online = (int) $one("SELECT COUNT(DISTINCT install_id) FROM sessions WHERE ended_at IS NULL AND last_heartbeat >= UTC_TIMESTAMP() - INTERVAL 10 MINUTE");
    $dau = (int) $one("SELECT COUNT(DISTINCT install_id) FROM sessions WHERE last_heartbeat >= UTC_TIMESTAMP() - INTERVAL 1 DAY");
    $wau = (int) $one("SELECT COUNT(DISTINCT install_id) FROM sessions WHERE last_heartbeat >= UTC_TIMESTAMP() - INTERVAL 7 DAY");
    $mau = (int) $one("SELECT COUNT(DISTINCT install_id) FROM sessions WHERE last_heartbeat >= UTC_TIMESTAMP() - INTERVAL 30 DAY");
    $installs = (int) $one('SELECT COUNT(*) FROM installs');
    $seconds = (float) $one('SELECT COALESCE(SUM(duration_seconds), 0) FROM sessions');
    $avg = (float) $one('SELECT COALESCE(AVG(duration_seconds), 0) FROM sessions WHERE duration_seconds > 0');
    $sessionCount = (int) $one('SELECT COUNT(*) FROM sessions');

    $since = "UTC_DATE() - INTERVAL 29 DAY";
    $activeDays = $all("SELECT DATE(created_at) d, COUNT(DISTINCT install_id) n FROM events WHERE created_at >= $since GROUP BY d");
    $newDays = $all("SELECT DATE(first_seen) d, COUNT(*) n FROM installs WHERE first_seen >= $since GROUP BY d");
    $versions = $all("SELECT app_version k, COUNT(*) n FROM installs WHERE last_seen >= UTC_TIMESTAMP() - INTERVAL 30 DAY GROUP BY k ORDER BY n DESC LIMIT 15");
    $oses = $all("SELECT CONCAT(os, IF(os_version = '', '', CONCAT(' ', os_version)), ' · ', arch) k, COUNT(*) n FROM installs
        WHERE last_seen >= UTC_TIMESTAMP() - INTERVAL 30 DAY GROUP BY k ORDER BY n DESC LIMIT 15");

    $features = [];
    foreach (MAURF_FEATURES as $name => $key) {
        $rows = $all("SELECT COALESCE(JSON_UNQUOTE(JSON_EXTRACT(props, '$.$key')), '-') k, COUNT(*) n, COUNT(DISTINCT install_id) u
            FROM events WHERE name = ? AND created_at >= UTC_TIMESTAMP() - INTERVAL 30 DAY GROUP BY k ORDER BY n DESC", [$name]);
        $features[$name] = ['key' => $key, 'rows' => $rows, 'total' => array_sum(array_column($rows, 'n'))];
    }
    uasort($features, fn ($a, $b) => $b['total'] <=> $a['total']);

    $tok = $db->query('SELECT COALESCE(SUM(input_tokens),0) i, COALESCE(SUM(output_tokens),0) o, COALESCE(SUM(cached_tokens),0) c, COALESCE(SUM(requests),0) r FROM token_usage')->fetch();
    $tokModels = $all('SELECT provider, model, SUM(requests) r, SUM(input_tokens) i, SUM(output_tokens) o, SUM(cached_tokens) c
        FROM token_usage GROUP BY provider, model ORDER BY SUM(input_tokens + output_tokens) DESC LIMIT 40');
    $tokDays = $all("SELECT day d, SUM(input_tokens + output_tokens) n FROM token_usage WHERE day >= $since GROUP BY day");

    $siteDownloads = $all('SELECT version, kind, SUM(hits) n FROM downloads GROUP BY version, kind ORDER BY version DESC, n DESC');
    $github = github_releases($db, $config);
} catch (Throwable $e) {
    error_log('maurf dashboard: ' . $e->getMessage());
    page('Maurf analytics', '<main><h1>Maurf analytics</h1><p class="error">The database could not be read. Check the settings in ~/maurf-private/analytics.php.</p></main>');
}

/** Total downloads per release from GitHub, kept for an hour (60 API calls an hour without a token). */
function github_releases(PDO $db, array $config): array
{
    $repo = (string) ($config['github_repo'] ?? '');
    if (!preg_match('#^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$#', $repo)) {
        return ['error' => 'Set github_repo in the config.', 'rows' => []];
    }
    $cached = $db->query("SELECT v FROM meta WHERE k = 'github'")->fetchColumn();
    $cached = $cached ? json_decode($cached, true) : null;
    if (is_array($cached) && ($cached['at'] ?? 0) > time() - 3600) {
        return $cached;
    }
    $headers = ['Accept: application/vnd.github+json', 'User-Agent: maurf-analytics', 'X-GitHub-Api-Version: 2022-11-28'];
    if (($config['github_token'] ?? '') !== '') {
        $headers[] = 'Authorization: Bearer ' . $config['github_token'];
    }
    $ch = curl_init("https://api.github.com/repos/$repo/releases?per_page=50");
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_HTTPHEADER => $headers, CURLOPT_TIMEOUT => 8, CURLOPT_FOLLOWLOCATION => false]);
    $body = curl_exec($ch);
    $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    $result = ['at' => time(), 'rows' => [], 'error' => null];
    $list = $status === 200 ? json_decode((string) $body, true) : null;
    if (!is_array($list)) {
        $result['error'] = $status === 404
            ? 'GitHub says the repository was not found: it is private, so add a read-only github_token to the config.'
            : "GitHub answered $status.";
    } else {
        foreach ($list as $release) {
            $downloads = 0;
            foreach ($release['assets'] ?? [] as $asset) {
                $downloads += (int) ($asset['download_count'] ?? 0);
            }
            $result['rows'][] = ['tag' => (string) ($release['tag_name'] ?? ''), 'date' => substr((string) ($release['published_at'] ?? ''), 0, 10), 'n' => $downloads];
        }
    }
    $db->prepare("REPLACE INTO meta (k, v) VALUES ('github', ?)")->execute([json_encode($result)]);
    return $result;
}

// ---- view -------------------------------------------------------------------------------

function num($n): string
{
    $n = (float) $n;
    if ($n >= 1e9) return number_format($n / 1e9, 2) . 'B';
    if ($n >= 1e6) return number_format($n / 1e6, 2) . 'M';
    if ($n >= 1e4) return number_format($n / 1e3, 1) . 'k';
    return number_format($n);
}

function duration(float $s): string
{
    if ($s < 60) return round($s) . ' s';
    if ($s < 3600) return round($s / 60) . ' min';
    return number_format($s / 3600, 1) . ' h';
}

function tile(string $label, string $value, string $class = ''): string
{
    return '<div class="card stat ' . $class . '"><b>' . h($value) . '</b><span>' . h($label) . '</span></div>';
}

/** One bar per day for the last 30 days (UTC); missing days are 0. */
function days_chart(array $rows): string
{
    $byDay = array_column($rows, 'n', 'd');
    $points = [];
    for ($i = 29; $i >= 0; $i--) {
        $d = gmdate('Y-m-d', time() - $i * 86400);
        $points[$d] = (float) ($byDay[$d] ?? 0);
    }
    $max = max(1, ...array_values($points));
    $w = 600; $hgt = 120; $bw = $w / 30;
    $svg = "<svg viewBox=\"0 0 $w " . ($hgt + 16) . "\" role=\"img\">";
    $x = 0;
    foreach ($points as $d => $v) {
        $bh = $v > 0 ? max(2, $v / $max * $hgt) : 0;
        $svg .= sprintf('<rect x="%.1f" y="%.1f" width="%.1f" height="%.1f" rx="1.5" fill="#c1ff71" opacity=".85"><title>%s: %s</title></rect>',
            $x + 1, $hgt - $bh, $bw - 2, $bh, h($d), h(num($v)));
        $x += $bw;
    }
    $svg .= '<text x="0" y="' . ($hgt + 13) . '" fill="#92958e" font-size="10">' . h(array_key_first($points)) . '</text>'
        . '<text x="' . $w . '" y="' . ($hgt + 13) . '" fill="#92958e" font-size="10" text-anchor="end">' . h(array_key_last($points)) . '</text>'
        . '<text x="0" y="10" fill="#92958e" font-size="10">max ' . h(num($max)) . '</text></svg>';
    return $svg;
}

/** A table with a bar per row, sized against the largest. */
function bars_table(array $rows, string $label, string $key = 'k'): string
{
    if (!$rows) {
        return '<p class="muted">No data yet.</p>';
    }
    $max = max(1, ...array_map(fn ($r) => (float) $r['n'], $rows));
    $out = '<table><tr><th>' . h($label) . '</th><th class="n">Count</th><th style="width:40%"></th></tr>';
    foreach ($rows as $r) {
        $out .= '<tr><td>' . h($r[$key]) . '</td><td class="n">' . h(num($r['n'])) . '</td><td><div class="bar" style="width:'
            . round((float) $r['n'] / $max * 100, 1) . '%"></div></td></tr>';
    }
    return $out . '</table>';
}

$featureHtml = '';
foreach ($features as $name => $f) {
    $featureHtml .= '<div class="card"><h2>' . h(str_replace('_', ' ', $name)) . ' · ' . h(num($f['total'])) . ' in 30 days</h2>'
        . bars_table($f['rows'], $f['key']) . '</div>';
}

$modelRows = '';
foreach ($tokModels as $m) {
    $modelRows .= '<tr><td>' . h($m['provider']) . '</td><td>' . h($m['model']) . '</td><td class="n">' . h(num($m['r'])) . '</td><td class="n">'
        . h(num($m['i'])) . '</td><td class="n">' . h(num($m['o'])) . '</td><td class="n">' . h(num($m['c'])) . '</td></tr>';
}

$siteRows = '';
foreach ($siteDownloads as $r) {
    $siteRows .= '<tr><td>' . h($r['version']) . '</td><td>' . h($r['kind']) . '</td><td class="n">' . h(num($r['n'])) . '</td></tr>';
}
$ghRows = '';
foreach ($github['rows'] ?? [] as $r) {
    $ghRows .= '<tr><td>' . h($r['tag']) . '</td><td>' . h($r['date']) . '</td><td class="n">' . h(num($r['n'])) . '</td></tr>';
}

page('Maurf analytics', '<main><header><div><h1>Maurf analytics</h1><span class="muted">All times UTC. Updated ' . h(gmdate('Y-m-d H:i')) . '</span></div>'
    . '<form method="post"><input type="hidden" name="csrf" value="' . h($csrf) . '"><button class="ghost" name="logout" value="1">Sign out</button></form></header>'
    . '<div class="grid">'
    . tile('Online now (heartbeat in 10 min)', num($online), 'live')
    . tile('Active, last 24 hours', num($dau))
    . tile('Active, last 7 days', num($wau))
    . tile('Active, last 30 days', num($mau))
    . tile('Installs, all time', num($installs))
    . tile('Hours used, all time', number_format($seconds / 3600, 1))
    . tile('Average session', duration($avg))
    . tile('Sessions, all time', num($sessionCount))
    . '</div>'
    . '<div class="cols"><div class="card"><h2>Active installs per day</h2>' . days_chart($activeDays) . '</div>'
    . '<div class="card"><h2>New installs per day</h2>' . days_chart($newDays) . '</div></div>'
    . '<div class="cols"><div class="card"><h2>App versions (active in 30 days)</h2>' . bars_table($versions, 'Version') . '</div>'
    . '<div class="card"><h2>Operating systems (active in 30 days)</h2>' . bars_table($oses, 'OS') . '</div></div>'
    . '<h2 style="margin-top:22px">Top features</h2><div class="cols">' . $featureHtml . '</div>'
    . '<h2 style="margin-top:22px">Tokens, all users, all models</h2><div class="grid">'
    . tile('Input tokens', num($tok['i'])) . tile('Output tokens', num($tok['o'])) . tile('Cached input tokens', num($tok['c']))
    . tile('Model requests', num($tok['r'])) . '</div>'
    . '<div class="cols"><div class="card"><h2>Tokens per day (input + output)</h2>' . days_chart($tokDays) . '</div>'
    . '<div class="card"><h2>By model</h2>' . ($modelRows ? '<table><tr><th>Provider</th><th>Model</th><th class="n">Requests</th><th class="n">Input</th><th class="n">Output</th><th class="n">Cached</th></tr>' . $modelRows . '</table>' : '<p class="muted">No data yet.</p>') . '</div></div>'
    . '<h2 style="margin-top:22px">Downloads</h2><div class="cols">'
    . '<div class="card"><h2>Website download buttons (maurf.com)</h2>' . ($siteRows ? '<table><tr><th>Version</th><th>File</th><th class="n">Downloads</th></tr>' . $siteRows . '</table>' : '<p class="muted">No downloads counted yet.</p>') . '</div>'
    . '<div class="card"><h2>GitHub Releases (all assets)</h2>' . (($github['error'] ?? null) ? '<p class="error">' . h($github['error']) . '</p>' : '')
    . ($ghRows ? '<table><tr><th>Release</th><th>Published</th><th class="n">Downloads</th></tr>' . $ghRows . '</table>' : '') . '<p class="muted">Checked hourly. Installers are served from maurf.com, so most downloads show on the left.</p></div></div>'
    . '<p class="muted">Raw events are deleted after 12 months; installs, sessions and token totals are kept. In-app updates are not counted as downloads.</p></main>');
