<?php
/**
 * banners.php — Banners promocionales de la home (Next.js)
 *
 * GET /api/banners.php → banners vigentes hoy (hora Argentina), en orden.
 *
 * Electron solo sincroniza los activos; acá se filtra además:
 *  - el rango de fechas (así se prenden/apagan solos aunque la notebook esté apagada)
 *  - los de una promoción (product_ids) sin ningún producto visible con stock
 *  - los que llevan a un producto que dejó de estar visible o quedó sin stock
 *
 * Subir a: public_html/pandorabox/api/banners.php
 */

require_once __DIR__ . '/db.php';

corsHeaders('GET, OPTIONS');

if ($_SERVER['REQUEST_METHOD'] !== 'GET') {
    http_response_code(405); echo json_encode(['error' => 'Method not allowed']); exit;
}

try {
    initSchema();
    $pdo = getConnection();

    $today = substr(argentinaNow(), 0, 10);

    $stmt = $pdo->prepare("
        SELECT b.*, p.price AS product_price, p.compare_at_price AS product_compare_at_price,
               p.offer_price AS product_offer_price, p.offer_from AS product_offer_from, p.offer_to AS product_offer_to,
               (SELECT i.filename FROM web_product_images i
                 WHERE i.product_id = b.link_product_id ORDER BY i.sort_order ASC LIMIT 1) AS product_image
        FROM web_banners b
        LEFT JOIN web_products p ON p.id = b.link_product_id
        WHERE (b.date_from IS NULL OR b.date_from <= ?)
          AND (b.date_to   IS NULL OR b.date_to   >= ?)
          AND (b.link_product_id IS NULL OR (p.visible = 1 AND p.stock > 0))
        ORDER BY b.sort_order ASC, b.id ASC
    ");
    $stmt->execute([$today, $today]);

    $banners = $stmt->fetchAll();

    // Productos de las promociones: solo los visibles, en el orden elegido
    $allIds = [];
    foreach ($banners as $b) {
        if ($b['product_ids']) $allIds = array_merge($allIds, array_map('intval', explode(',', $b['product_ids'])));
    }
    $campaignProducts = [];
    if ($allIds = array_values(array_unique($allIds))) {
        $in = implode(',', array_fill(0, count($allIds), '?'));
        $stmtP = $pdo->prepare("
            SELECT p.id, p.stock,
                   (SELECT i.filename FROM web_product_images i
                     WHERE i.product_id = p.id ORDER BY i.sort_order ASC LIMIT 1) AS image
            FROM web_products p WHERE p.visible = 1 AND p.id IN ($in)
        ");
        $stmtP->execute($allIds);
        foreach ($stmtP->fetchAll() as $r) $campaignProducts[(int)$r['id']] = $r;
    }
    foreach ($banners as &$b) {
        if (!$b['product_ids']) { $b['product_ids'] = null; continue; }
        $b['product_ids'] = array_values(array_filter(
            array_map('intval', explode(',', $b['product_ids'])), fn($id) => isset($campaignProducts[$id])
        ));
        $inStock = array_filter($b['product_ids'], fn($id) => (int)$campaignProducts[$id]['stock'] > 0);
        $b['hidden'] = !$inStock;
        // Sin imagen propia: fotos de los primeros productos con stock que tengan una
        $b['campaign_images'] = array_slice(array_values(array_filter(
            array_map(fn($id) => $campaignProducts[$id]['image'], $inStock)
        )), 0, 8);
        $b['product_image'] = $b['campaign_images'][0] ?? null;
    }
    unset($b);
    $banners = array_values(array_filter($banners, fn($b) => empty($b['hidden'])));

    echo json_encode(array_map(function ($b) {
        $offer = $b['link_product_id'] ? applyOffer([
            'price'            => $b['product_price'],
            'compare_at_price' => $b['product_compare_at_price'],
            'offer_price'      => $b['product_offer_price'],
            'offer_from'       => $b['product_offer_from'],
            'offer_to'         => $b['product_offer_to'],
        ]) : null;
        return [
            'id'          => (int)$b['id'],
            'title'       => $b['title'],
            'subtitle'    => $b['subtitle'],
            'badge'       => $b['badge'],
            'fine_print'  => $b['fine_print'],
            'theme'       => $b['theme'],
            // Imagen propia del banner; si no tiene y lleva a un producto, la primera del producto
            'image_url'   => $b['image_filename'] ? BANNER_IMAGES_URL . '/' . $b['image_filename']
                           : ($b['product_image'] ? productImageUrl($b['product_image']) : null),
            // Promoción sin imagen propia: hasta 8 fotos de sus productos
            'images'      => $b['image_filename'] ? [] : array_map('productImageUrl', $b['campaign_images'] ?? []),
            'link_href'   => $b['link_href'],
            'button_text' => $b['button_text'],
            'occasion'    => $b['occasion'],
            // Productos de la promoción (/catalogo?oferta=<id>); null = banner común
            'product_ids' => $b['product_ids'],
            // Solo en banners de producto: precio actual y anterior (tachado si es mayor)
            'price'            => $offer ? $offer['price'] : null,
            'compare_at_price' => $offer ? $offer['compare_at_price'] : null,
        ];
    }, $banners));

} catch (Exception $e) {
    apiError($e);
}
