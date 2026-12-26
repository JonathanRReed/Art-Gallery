// Another tab can add or remove pictures while the gallery is open.
export function deleteGalleryItems(storage, ids) {
  const current = JSON.parse(storage.getItem('gallery') ?? '[]');
  const updated = current.filter((item) => !ids.has(item.savedAt));
  storage.setItem('gallery', JSON.stringify(updated));
  return updated;
}
