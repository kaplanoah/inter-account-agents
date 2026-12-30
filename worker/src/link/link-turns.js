/**
 * Ends the turns of background Claudes on links. A turn that is cut short gives its messages back as
 * unread, so a new chat starts for them once nothing stops it any more.
 * @typedef {import("../core/log.js").Context} Context
 */

/**
 * @param {Context} context
 * @param {string} linkId
 */
export function endLinkTurn({ sql }, linkId) {
  const [turn] = sql
    .exec("DELETE FROM link_turns WHERE link_id = ? RETURNING read_from", linkId)
    .toArray();
  sql.exec(
    `UPDATE link_answering SET read_to = MIN(read_to, COALESCE(?, read_to)), attempts = 0, retry_at = 0
     WHERE link_id = ?`,
    turn?.read_from ?? null,
    linkId,
  );
}

/**
 * @param {Context} context
 * @param {string} [ownerId] Everyone's, unless given.
 */
export function endLinkTurnsOf(context, ownerId) {
  const links = context.sql
    .exec(
      `SELECT link_id FROM link_answering JOIN links ON links.id = link_id
       WHERE ?1 IS NULL OR owner_id = ?1`,
      ownerId ?? null,
    )
    .toArray();
  for (const { link_id: linkId } of links) endLinkTurn(context, linkId);
}
