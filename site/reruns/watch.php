<?php
// The check from outside the house. Cron runs it every five minutes on the web server:
//   */5 * * * * /usr/bin/php /var/www/html/reruns/watch.php >> ~/reruns-watch.log 2>&1
// The Rerun 24/7 service at home sends the week to update.php at least every ten minutes.
// When schedule.json has not been written for 25 minutes the service, the machine or the
// internet at home is down, and nothing at home can say so. This says it, to the Discord
// webhook the service passed along (alerts.dat), again every six hours while it lasts, and
// once more when the service is heard from again. With no address it does nothing.
// WATCH_DRY=1 prints what it would send and sends nothing.
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }

const SILENT_AFTER = 25 * 60;
const AGAIN_AFTER = 6 * 3600;
$dir = __DIR__;
$dry = getenv('WATCH_DRY') === '1';

function how_long($sec) {
    $m = max(1, (int) round($sec / 60));
    if ($m < 60) return "$m min";
    $h = intdiv($m, 60);
    if ($h < 24) return $h . ' h' . ($m % 60 ? ' ' . ($m % 60) . ' min' : '');
    return intdiv($h, 24) . ' day' . ($h >= 48 ? 's' : '') . ($h % 24 ? ' ' . ($h % 24) . ' h' : '');
}

// The address, unlocked with the key in config.php. Null when there is none.
function alert_address($dir) {
    $key = @include $dir . '/config.php';
    $raw = base64_decode((string) @file_get_contents($dir . '/alerts.dat'), true);
    if (!is_string($key) || $raw === false || strlen($raw) < 30) return null;
    $plain = openssl_decrypt(substr($raw, 28), 'aes-256-gcm', hash('sha256', $key, true), OPENSSL_RAW_DATA, substr($raw, 0, 12), substr($raw, 12, 16));
    $a = $plain === false ? null : json_decode($plain, true);
    return is_array($a) && isset($a['url']) && preg_match('#^https://#', $a['url']) ? $a : null;
}

// One message. True when the address took it.
function tell($a, $head, $text, $mention, $dry) {
    $line = "**$head**\n$text";
    $discord = (bool) preg_match('#^https://([a-z0-9-]+\.)?(discord\.com|discordapp\.com)/#i', $a['url']);
    $who = $discord && $mention && !empty($a['mention']) ? $a['mention'] : '';
    $body = $discord
        ? ['content' => $who ? "<@$who> $line" : $line, 'allowed_mentions' => ['parse' => [], 'users' => $who ? [$who] : []]]
        : ['text' => str_replace('**', '', $line), 'content' => $line];
    if ($dry) { echo 'would send: ' . json_encode($body, JSON_UNESCAPED_SLASHES) . "\n"; return true; }
    $c = curl_init($a['url']);
    curl_setopt_array($c, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => json_encode($body), CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
        CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 15, CURLOPT_FOLLOWLOCATION => false, CURLOPT_PROTOCOLS => CURLPROTO_HTTPS]);
    curl_exec($c);
    $code = curl_getinfo($c, CURLINFO_HTTP_CODE);
    curl_close($c);
    echo date('Y-m-d H:i:s') . "  $head: $text" . ($code >= 200 && $code < 300 ? '' : "  (not sent: the address answered $code)") . "\n";
    return $code >= 200 && $code < 300;
}

$a = alert_address($dir);
if (!$a) exit;
$written = @filemtime($dir . '/schedule.json');
if (!$written) exit; // never set up
$now = time();
$stateFile = $dir . '/watch-state.json';
$state = json_decode((string) @file_get_contents($stateFile), true);
if (!is_array($state)) $state = ['down' => false, 'since' => 0, 'told' => 0];
$before = $state;
$silent = $now - $written;

if ($silent > SILENT_AFTER) {
    if (empty($state['down'])) {
        $text = 'Nothing has been heard from the rerun service at home for ' . how_long($silent) . '. The machine, the service or the internet at home is down, so the stream is very likely off the air.';
        if (tell($a, 'Reruns: problem', $text, true, $dry)) $state = ['down' => true, 'since' => $written, 'told' => $now];
    } elseif ($now - $state['told'] >= AGAIN_AFTER) {
        if (tell($a, 'Reruns: still a problem', 'Still nothing from the rerun service at home after ' . how_long($now - $state['since']) . '.', false, $dry)) $state['told'] = $now;
    }
} elseif (!empty($state['down'])) {
    if (tell($a, 'Reruns: back to normal', 'The rerun service at home is being heard from again. It was silent for ' . how_long($written - $state['since']) . '.', false, $dry)) $state = ['down' => false, 'since' => 0, 'told' => 0];
}
if ($state !== $before && !$dry) file_put_contents($stateFile, json_encode($state), LOCK_EX);
