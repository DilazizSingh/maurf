<?php
// GET /api/download?v=0.12.0&f=Maurf_0.12.0_aarch64.dmg: counts a download from the website's
// buttons (per day, version and file type; nothing about the visitor), then sends the browser on
// to the file in downloads/. In-app updates read downloads/ directly and are not counted.
define('MAURF_ANALYTICS', true);
require __DIR__ . '/_lib/maurf.php';

$version = (string) ($_GET['v'] ?? '');
$file = (string) ($_GET['f'] ?? '');
$ok = preg_match('/^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.]{1,20})?$/', $version)
    && preg_match('/^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/', $file)
    && strpos($file, '..') === false;
$path = $ok ? dirname(__DIR__) . "/downloads/v$version/$file" : '';
if (!$ok || !is_file($path)) {
    http_response_code(404);
    header('Cache-Control: no-store');
    echo 'Not found';
    exit;
}

$kinds = ['dmg' => 'macos', 'exe' => 'windows', 'AppImage' => 'appimage', 'deb' => 'deb', 'rpm' => 'rpm'];
$kind = $kinds[pathinfo($file, PATHINFO_EXTENSION)] ?? 'other';
if (maurf_config() !== null && ($_SERVER['REQUEST_METHOD'] ?? '') === 'GET') {
    try {
        $count = fn () => maurf_db()->prepare('INSERT INTO downloads (day, version, kind, hits) VALUES (UTC_DATE(), ?, ?, 1)
            ON DUPLICATE KEY UPDATE hits = hits + 1')->execute([$version, $kind]);
        try {
            $count();
        } catch (PDOException $e) {
            maurf_schema();
            $count();
        }
    } catch (Throwable $e) {
        // Counting is best effort; the download always goes ahead.
        error_log('maurf download count: ' . $e->getMessage());
    }
}

header('Cache-Control: no-store');
header('X-Robots-Tag: noindex');
header('Location: /downloads/v' . rawurlencode($version) . '/' . rawurlencode($file), true, 302);
