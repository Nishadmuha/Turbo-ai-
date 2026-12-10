// Older posts stored image descriptions only in the media library. Resolve that
// description at read time, without rewriting published content or media records.
export async function withFeaturedImageAlt(db, rows) {
  const paths = [...new Set(rows.filter(row => row && typeof row.hero_image_alt !== 'string' && row.hero_image).map(row => row.hero_image))];
  const media = paths.length ? await db.collection('cms_media').find({ path: { $in: paths } }, { projection: { _id: 0, path: 1, alt: 1 } }).toArray() : [];
  const descriptions = new Map(media.map(item => [item.path, typeof item.alt === 'string' ? item.alt : '']));
  return rows.map(row => row ? { ...row, hero_image_alt: typeof row.hero_image_alt === 'string' ? row.hero_image_alt : descriptions.get(row.hero_image) || '' } : row);
}
