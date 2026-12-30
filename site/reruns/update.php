<?php
// Takes the week from the Rerun 24/7 service at home and keeps it as schedule.json, which
// the page beside this file reads. The sender proves itself with the key in config.php.
header('Content-Type: application/json');
header('Cache-Control: no-store');

function stop($code, $why) {
    http_response_code($code);
    echo json_encode(['error' => $why]);
    exit;
}

$key = @include __DIR__ . '/config.php';
if (!is_string($key) || strlen($key) < 24) stop(500, 'not set up');
if ($_SERVER['REQUEST_METHOD'] !== 'POST') stop(405, 'POST only');
$given = isset($_SERVER['HTTP_X_KEY']) ? (string) $_SERVER['HTTP_X_KEY'] : '';
if (!hash_equals($key, $given)) stop(403, 'key');

$raw = file_get_contents('php://input', false, null, 0, 300001);
if ($raw === false || strlen($raw) > 300000) stop(413, 'too large');
$data = json_decode($raw, true);
if (!is_array($data) || !isset($data['v']) || $data['v'] !== 1 || !isset($data['week']) || !is_array($data['week']) || count($data['week']) > 500) stop(400, 'not a schedule');

// Written out again from what was read, so nothing but JSON ever lands in the file.
$out = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
if ($out === false || file_put_contents(__DIR__ . '/schedule.json', $out, LOCK_EX) === false) stop(500, 'could not write');

// The sender also says where alerts go (a Discord webhook), for watch.php beside this file,
// which cron runs and which says so when this address stops being written to. Whoever has
// that address can post with it, so it is kept locked with the key in config.php: reading
// alerts.dat from the web gives nothing. The file has to exist already and be writable.
$hook = isset($_SERVER['HTTP_X_ALERTS']) ? trim((string) $_SERVER['HTTP_X_ALERTS']) : '';
$file = __DIR__ . '/alerts.dat';
if ($hook !== '' && is_writable($file)) {
    $who = isset($_SERVER['HTTP_X_ALERTS_MENTION']) ? trim((string) $_SERVER['HTTP_X_ALERTS_MENTION']) : '';
    if ($hook === 'off') {
        if (filesize($file) > 0) file_put_contents($file, '', LOCK_EX);
    } elseif (preg_match('#^https://[^\s"\'<>\\\\]{8,400}$#', $hook)) {
        $iv = random_bytes(12);
        $tag = '';
        $plain = json_encode(['url' => $hook, 'mention' => preg_match('/^\d{15,22}$/', $who) ? $who : '']);
        $locked = openssl_encrypt($plain, 'aes-256-gcm', hash('sha256', $key, true), OPENSSL_RAW_DATA, $iv, $tag);
        if ($locked !== false) file_put_contents($file, base64_encode($iv . $tag . $locked), LOCK_EX);
    }
}
echo json_encode(['ok' => true]);
