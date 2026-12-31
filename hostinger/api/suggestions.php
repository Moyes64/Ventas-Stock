<?php
/**
 * suggestions.php — Juegos del catálogo que los clientes sugieren sumar a la
 * selección de verano de pandorabox-web ("¿Qué juego llevarías vos?").
 *
 * POST /api/suggestions.php → la web guarda una sugerencia (público, sin API
 *                             key, origen restringido y con límite por IP).
 *                             body: { productId, internal? }
 * GET  /api/suggestions.php → Ventas-Stock trae el listado agrupado por juego
 *                             para Reportes > Búsquedas web (requiere X-Api-Key).
 *                             ?dateFrom=YYYY-MM-DD&dateTo=YYYY-MM-DD&includeInternal=1
 *
 * No guarda datos de contacto. Las tablas se crean acá (y no en db.php) para
 * que alcance con subir este archivo.
 *
 * Subir a: public_html/pandorabox/api/suggestions.php
 */

require_once __DIR__ . '/db.php';

corsHeadersRestricted('GET, POST, OPTIONS');

const SUGGESTION_MAX_ATTEMPTS = 20;
const SUGGESTION_WINDOW_MINUTES = 15;

function initSuggestionsSchema(PDO $pdo): void {
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS game_suggestions (
            id          INT AUTO_INCREMENT PRIMARY KEY,
            created_at  DATETIME NOT NULL,
            product_id  INT NOT NULL,             -- = web_products.id
            game        VARCHAR(255) NOT NULL,    -- nombre al sugerirlo, por si después se borra
            is_internal TINYINT(1) NOT NULL DEFAULT 0,
            INDEX (created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");
    $pdo->exec("
        CREATE TABLE IF NOT EXISTS game_suggestion_attempts (
            id         INT AUTO_INCREMENT PRIMARY KEY,
            ip         VARCHAR(45) NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX (ip, created_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    ");
}

$method = $_SERVER['REQUEST_METHOD'];

if ($method === 'POST') {
    try {
        $body = json_decode(file_get_contents('php://input'), true);
        $productId = is_array($body) ? (int)($body['productId'] ?? 0) : 0;

        $pdo = getConnection();
        initSuggestionsSchema($pdo);

        $ip = clientIp();
        $stmt = $pdo->prepare(
            'SELECT COUNT(*) AS n FROM game_suggestion_attempts
             WHERE ip = ? AND created_at > (NOW() - INTERVAL ' . SUGGESTION_WINDOW_MINUTES . ' MINUTE)'
        );
        $stmt->execute([$ip]);
        if ((int)$stmt->fetch()['n'] >= SUGGESTION_MAX_ATTEMPTS) {
            http_response_code(429);
            echo json_encode(['error' => 'Ya recibimos varias sugerencias tuyas. Probá de nuevo en unos minutos.']);
            exit;
        }
        $pdo->prepare('INSERT INTO game_suggestion_attempts (ip) VALUES (?)')->execute([$ip]);
        $pdo->exec('DELETE FROM game_suggestion_attempts WHERE created_at < (NOW() - INTERVAL 1 DAY)');

        // Solo juegos que hoy están en la tienda
        $stmt = $pdo->prepare('SELECT name FROM web_products WHERE id = ? AND visible = 1');
        $stmt->execute([$productId]);
        $game = $stmt->fetchColumn();
        if ($game === false) {
            http_response_code(400);
            echo json_encode(['error' => 'Ese juego ya no está en el catálogo. Elegí otro.']);
            exit;
        }

        $pdo->prepare('INSERT INTO game_suggestions (created_at, product_id, game, is_internal) VALUES (?, ?, ?, ?)')
            ->execute([argentinaNow(), $productId, $game, !empty($body['internal']) ? 1 : 0]);
        echo json_encode(['ok' => true]);
    } catch (Exception $e) {
        apiError($e);
    }
    exit;
}

if ($method === 'GET') {
    validateApiKey();
    try {
        $pdo = getConnection();
        initSuggestionsSchema($pdo);

        $conditions = [];
        $params = [];
        if (empty($_GET['includeInternal'])) $conditions[] = 'is_internal = 0';
        if (!empty($_GET['dateFrom'])) { $conditions[] = 'created_at >= ?'; $params[] = $_GET['dateFrom'] . ' 00:00:00'; }
        if (!empty($_GET['dateTo']))   { $conditions[] = 'created_at <= ?'; $params[] = $_GET['dateTo'] . ' 23:59:59'; }
        $where = $conditions ? 'WHERE ' . implode(' AND ', $conditions) : '';

        $stmt = $pdo->prepare("
            SELECT product_id, MAX(game) AS game, COUNT(*) AS total, MAX(created_at) AS last_at
            FROM game_suggestions $where
            GROUP BY product_id
            ORDER BY total DESC, last_at DESC
            LIMIT 300
        ");
        $stmt->execute($params);
        echo json_encode(array_map(fn($r) => [
            'productId' => (int)$r['product_id'],
            'game'   => $r['game'],
            'count'  => (int)$r['total'],
            'lastAt' => $r['last_at'],
        ], $stmt->fetchAll()));
    } catch (Exception $e) {
        apiError($e);
    }
    exit;
}

http_response_code(405);
echo json_encode(['error' => 'Method not allowed']);
