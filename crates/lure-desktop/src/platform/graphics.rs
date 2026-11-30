//! Application-wide converted image ownership. Rio remains the graphics protocol authority.
use crate::terminal::{GraphicChange, TerminalGraphic};
use crate::terminal_session::{ProcessGeneration, TerminalSessionId};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub const MAX_GRAPHIC_BYTES: usize = 16 * 1024 * 1024;
pub const GRAPHICS_MEMORY_LIMIT: usize = 64 * 1024 * 1024;
pub const GLOBAL_GRAPHICS_MEMORY_LIMIT: usize = 256 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct GraphicsOwner {
    pub session: TerminalSessionId,
    pub generation: ProcessGeneration,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct ResourceKey {
    owner: GraphicsOwner,
    image: u32,
}
struct Entry {
    image: Arc<gpui::RenderImage>,
    bytes: usize,
    sequence: u64,
}

pub struct GraphicsResourceManager {
    entries: BTreeMap<ResourceKey, Entry>,
    released: Vec<(TerminalSessionId, Arc<gpui::RenderImage>, usize)>,
    sequence: u64,
    session_limit: usize,
    global_limit: usize,
}
impl Default for GraphicsResourceManager {
    fn default() -> Self {
        Self::with_limits(GRAPHICS_MEMORY_LIMIT, GLOBAL_GRAPHICS_MEMORY_LIMIT)
    }
}

impl GraphicsResourceManager {
    /// Construct a display cache with explicit byte budgets; defaults are the product limits.
    #[must_use]
    pub fn with_limits(session_limit: usize, global_limit: usize) -> Self {
        Self {
            entries: BTreeMap::new(),
            released: Vec::new(),
            sequence: 0,
            session_limit,
            global_limit,
        }
    }
}

#[derive(Clone, Debug)]
pub struct RenderGraphic {
    pub placement: TerminalGraphic,
    pub image: Arc<gpui::RenderImage>,
}
impl std::ops::Deref for RenderGraphic {
    type Target = TerminalGraphic;
    fn deref(&self) -> &Self::Target {
        &self.placement
    }
}

impl GraphicsResourceManager {
    pub fn apply(
        &mut self,
        owner: GraphicsOwner,
        changes: impl IntoIterator<Item = GraphicChange>,
    ) {
        for change in changes {
            match change {
                GraphicChange::Insert(id, data) => {
                    self.insert(ResourceKey { owner, image: id }, &data);
                }
                GraphicChange::Remove(id) => self.remove(ResourceKey { owner, image: id }),
            }
        }
    }
    fn insert(&mut self, key: ResourceKey, data: &rio_graphics::GraphicData) {
        // New placements refer to this version, never to pixels from a rejected predecessor.
        self.remove(key);
        // Reject invalid/oversize input BEFORE cloning/converting pixel storage.
        let Some(bytes) = validated_bytes(data) else {
            return;
        };
        let Some(image) = render_image(data) else {
            return;
        };
        self.sequence += 1;
        self.entries.insert(
            key,
            Entry {
                image,
                bytes,
                sequence: self.sequence,
            },
        );
        self.enforce_limits(key.owner.session);
    }
    fn enforce_limits(&mut self, session: TerminalSessionId) {
        while self.session_bytes(session) > self.session_limit {
            let key = self
                .entries
                .iter()
                .filter(|(key, _)| key.owner.session == session)
                .min_by_key(|(_, entry)| entry.sequence)
                .map(|(key, _)| *key);
            if let Some(key) = key {
                self.remove(key);
            } else {
                break;
            }
        }
        while self.logical_bytes() > self.global_limit {
            let key = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.sequence)
                .map(|(key, _)| *key);
            if let Some(key) = key {
                self.remove(key);
            } else {
                break;
            }
        }
    }
    fn remove(&mut self, key: ResourceKey) {
        if let Some(entry) = self.entries.remove(&key) {
            self.released
                .push((key.owner.session, entry.image, entry.bytes));
        }
    }
    /// Resolve only visible placements. Access order is updated when the image is submitted to paint.
    #[must_use]
    pub fn visible(
        &self,
        owner: GraphicsOwner,
        placements: Vec<TerminalGraphic>,
    ) -> Vec<RenderGraphic> {
        placements
            .into_iter()
            .filter_map(|placement| {
                self.entries
                    .get(&ResourceKey {
                        owner,
                        image: placement.image_id,
                    })
                    .map(|entry| RenderGraphic {
                        image: entry.image.clone(),
                        placement,
                    })
            })
            .collect()
    }
    pub fn submitted(&mut self, owner: GraphicsOwner, image: u32) {
        if let Some(entry) = self.entries.get_mut(&ResourceKey { owner, image }) {
            self.sequence += 1;
            entry.sequence = self.sequence;
        }
    }
    pub fn release_session(&mut self, session: TerminalSessionId) {
        let keys: Vec<_> = self
            .entries
            .keys()
            .filter(|key| key.owner.session == session)
            .copied()
            .collect();
        for key in keys {
            self.remove(key);
        }
    }
    #[cfg(test)]
    fn release_all(&mut self) {
        let entries = std::mem::take(&mut self.entries);
        self.released.extend(
            entries
                .into_iter()
                .map(|(key, entry)| (key.owner.session, entry.image, entry.bytes)),
        );
    }
    #[must_use]
    #[cfg(test)]
    fn take_released(&mut self) -> Vec<Arc<gpui::RenderImage>> {
        std::mem::take(&mut self.released)
            .into_iter()
            .map(|(_, image, _)| image)
            .collect()
    }
    /// Only the window owning these sessions may remove their images from its atlas.
    #[must_use]
    pub fn take_released_for(
        &mut self,
        sessions: &BTreeSet<TerminalSessionId>,
    ) -> Vec<Arc<gpui::RenderImage>> {
        let (owned, others): (Vec<_>, Vec<_>) = self
            .released
            .drain(..)
            .partition(|(session, _, _)| sessions.contains(session));
        self.released = others;
        owned.into_iter().map(|(_, image, _)| image).collect()
    }
    #[must_use]
    pub fn logical_bytes(&self) -> usize {
        self.entries.values().map(|entry| entry.bytes).sum()
    }
    #[must_use]
    pub fn pending_release_bytes(&self) -> usize {
        self.released.iter().map(|(_, _, bytes)| bytes).sum()
    }
    #[must_use]
    pub fn session_bytes(&self, session: TerminalSessionId) -> usize {
        self.entries
            .iter()
            .filter(|(key, _)| key.owner.session == session)
            .map(|(_, entry)| entry.bytes)
            .sum()
    }
    pub fn set_session_limit(&mut self, session: TerminalSessionId, limit: usize) {
        self.session_limit = limit;
        self.enforce_limits(session);
    }
}

fn validated_bytes(data: &rio_graphics::GraphicData) -> Option<usize> {
    let pixels = data.width.checked_mul(data.height)?;
    let bytes = pixels.checked_mul(4)?;
    if bytes == 0 || bytes > MAX_GRAPHIC_BYTES {
        return None;
    }
    let channels = match data.color_type {
        rio_graphics::ColorType::Rgb => 3,
        rio_graphics::ColorType::Rgba => 4,
    };
    (data.pixels.len() == pixels.checked_mul(channels)?).then_some(bytes)
}

fn render_image(data: &rio_graphics::GraphicData) -> Option<Arc<gpui::RenderImage>> {
    let bytes = validated_bytes(data)?;
    let width = u32::try_from(data.width).ok()?;
    let height = u32::try_from(data.height).ok()?;
    let mut converted = Vec::with_capacity(bytes);
    match data.color_type {
        rio_graphics::ColorType::Rgb => {
            for pixel in data.pixels.chunks_exact(3) {
                converted.extend_from_slice(&[pixel[2], pixel[1], pixel[0], 255]);
            }
        }
        rio_graphics::ColorType::Rgba => {
            for pixel in data.pixels.chunks_exact(4) {
                converted.extend_from_slice(&[pixel[2], pixel[1], pixel[0], pixel[3]]);
            }
        }
    }
    let buffer =
        image::ImageBuffer::<image::Rgba<u8>, Vec<u8>>::from_raw(width, height, converted)?;
    Some(Arc::new(gpui::RenderImage::new(smallvec::smallvec![
        image::Frame::new(buffer)
    ])))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::TerminalGrid;
    fn owners() -> (GraphicsOwner, GraphicsOwner) {
        let mut registry = crate::terminal_session::SessionRegistry::default();
        let (a, _) = registry.open_or_get(
            crate::project_catalog::ProjectDirectory::new(tempfile::tempdir().unwrap().path())
                .unwrap(),
            |_| (),
        );
        let (b, _) = registry.open_or_get(
            crate::project_catalog::ProjectDirectory::new(tempfile::tempdir().unwrap().path())
                .unwrap(),
            |_| (),
        );
        (
            GraphicsOwner {
                session: a,
                generation: ProcessGeneration::default(),
            },
            GraphicsOwner {
                session: b,
                generation: ProcessGeneration::default(),
            },
        )
    }
    fn image(id: u32) -> Vec<GraphicChange> {
        let mut terminal = TerminalGrid::new(2, 40);
        terminal
            .process(format!("\x1b_Ga=T,f=32,s=1,v=1,i={id},c=1,r=1;/wAA/w==\x1b\\").as_bytes());
        terminal.take_graphics_changes()
    }
    #[test]
    fn global_eviction_uses_all_sessions_and_visible_submission_updates_lru() {
        let (a, b) = owners();
        let mut resources = GraphicsResourceManager {
            global_limit: 8,
            session_limit: 8,
            ..Default::default()
        };
        resources.apply(a, image(1));
        resources.apply(b, image(1));
        resources.submitted(a, 1);
        resources.apply(a, image(2));
        assert_eq!(resources.session_bytes(a.session), 8);
        assert_eq!(
            resources.session_bytes(b.session),
            0,
            "global LRU must evict another session's older image"
        );
        assert_eq!(resources.logical_bytes(), 8);
        assert_eq!(resources.pending_release_bytes(), 4);
        resources.release_all();
        assert_eq!(resources.logical_bytes(), 0);
        assert_eq!(resources.take_released().len(), 3);
        assert_eq!(resources.pending_release_bytes(), 0);
    }
    #[test]
    fn replacements_and_generation_isolation_do_not_accumulate_old_budget() {
        let (a, b) = owners();
        let mut resources = GraphicsResourceManager::default();
        resources.apply(a, image(1));
        resources.apply(b, image(1));
        resources.apply(a, image(1));
        assert_eq!(resources.logical_bytes(), 8);
        assert_eq!(resources.take_released().len(), 1);
        let new = GraphicsOwner {
            generation: a.generation.next(),
            ..a
        };
        resources.apply(new, image(1));
        assert_eq!(resources.session_bytes(a.session), 8);
        resources.apply(a, [GraphicChange::Remove(1)]);
        assert_eq!(resources.session_bytes(a.session), 4);
        resources.release_session(a.session);
        assert_eq!(resources.session_bytes(b.session), 4);
        assert_eq!(resources.take_released().len(), 2);
    }
    #[test]
    fn dimensions_lengths_and_single_image_cap_are_checked_before_conversion() {
        let GraphicChange::Insert(_, mut data) = image(1).remove(0) else {
            panic!("expected decoded image");
        };
        assert_eq!(validated_bytes(&data), Some(4));
        data.width = usize::MAX;
        assert_eq!(validated_bytes(&data), None);
        data.width = MAX_GRAPHIC_BYTES / 4 + 1;
        assert_eq!(validated_bytes(&data), None);
        data.width = 2;
        assert_eq!(validated_bytes(&data), None);
        data.width = 0;
        assert_eq!(validated_bytes(&data), None);
    }
    #[test]
    fn protocol_screen_switch_reuploads_same_id_without_cross_screen_pixels() {
        let (owner, _) = owners();
        let mut resources = GraphicsResourceManager::default();
        let mut terminal = TerminalGrid::new(4, 40);
        terminal.process(b"\x1b_Ga=T,f=32,s=1,v=1,i=1,c=1,r=1;/wAA/w==\x1b\\");
        resources.apply(owner, terminal.take_graphics_changes());
        let original = resources.visible(owner, terminal.graphics())[0]
            .image
            .clone();
        terminal.process(b"\x1b[?1049h\x1b_Ga=T,f=32,s=1,v=1,i=1,c=1,r=1;AP8A/w==\x1b\\");
        resources.apply(owner, terminal.take_graphics_changes());
        assert_ne!(
            resources.visible(owner, terminal.graphics())[0]
                .image
                .as_bytes(0),
            original.as_bytes(0)
        );
        terminal.process(b"\x1b[?1049l");
        resources.apply(owner, terminal.take_graphics_changes());
        assert_eq!(
            resources.visible(owner, terminal.graphics())[0]
                .image
                .as_bytes(0),
            original.as_bytes(0)
        );
    }
    #[test]
    fn cross_window_eviction_routes_release_to_the_owning_atlas_only() {
        let (a, b) = owners();
        let window_a = BTreeSet::from([a.session]);
        let window_b = BTreeSet::from([b.session]);
        let mut resources = GraphicsResourceManager {
            global_limit: 4,
            ..Default::default()
        };
        resources.apply(a, image(1));
        resources.apply(b, image(1));
        assert_eq!(resources.logical_bytes(), 4);
        assert!(resources.take_released_for(&window_b).is_empty());
        assert_eq!(resources.pending_release_bytes(), 4);
        assert_eq!(resources.take_released_for(&window_a).len(), 1);
        resources.release_session(a.session);
        assert_eq!(resources.session_bytes(b.session), 4);
        resources.release_session(b.session);
        assert_eq!(resources.take_released_for(&window_b).len(), 1);
        assert_eq!(resources.logical_bytes(), 0);
        assert_eq!(resources.pending_release_bytes(), 0);
    }
    #[test]
    fn rejected_same_id_replacement_invalidates_old_pixels_on_both_screens() {
        for alternate in [false, true] {
            let (owner, _) = owners();
            let mut terminal = TerminalGrid::new(4, 40);
            let mut resources = GraphicsResourceManager::default();
            terminal.process(b"\x1b_Ga=T,f=32,s=1,v=1,i=1,c=1,r=1;/wAA/w==\x1b\\");
            resources.apply(owner, terminal.take_graphics_changes());
            if alternate {
                terminal.process(b"\x1b[?1049h\x1b_Ga=T,f=32,s=1,v=1,i=1,c=1,r=1;AP8A/w==\x1b\\");
                resources.apply(owner, terminal.take_graphics_changes());
                let _ = resources.take_released();
            }
            assert_eq!(resources.visible(owner, terminal.graphics()).len(), 1);
            let pixels = "AAAA".repeat(2049 * 2049 * 4 / 3);
            let chunks: Vec<_> = pixels.as_bytes().chunks(4096).collect();
            for (index, chunk) in chunks.iter().enumerate() {
                let more = u8::from(index + 1 < chunks.len());
                let header = if index == 0 {
                    format!("\x1b_Ga=T,f=32,s=2049,v=2049,i=1,c=1,r=1,m={more};")
                } else {
                    format!("\x1b_Gm={more};")
                };
                terminal.process(header.as_bytes());
                terminal.process(chunk);
                terminal.process(b"\x1b\\");
            }
            let changes = terminal.take_graphics_changes();
            assert!(
                changes.iter().any(
                    |change| matches!(change, GraphicChange::Insert(1,data) if data.width==2049)
                ),
                "fixture must reach the display boundary"
            );
            resources.apply(owner, changes);
            assert!(
                resources.visible(owner, terminal.graphics()).is_empty(),
                "new placements must not bind to old pixels"
            );
            assert_eq!(resources.logical_bytes(), 0);
            assert_eq!(resources.pending_release_bytes(), 4);
            assert_eq!(resources.take_released().len(), 1);
            terminal.process(b"\rTEXT");
            assert!(
                terminal
                    .lines()
                    .iter()
                    .any(|line| line.text().contains("TEXT"))
            );
            if alternate {
                terminal.process(b"\x1b[?1049l");
                resources.apply(owner, terminal.take_graphics_changes());
                assert_eq!(resources.visible(owner, terminal.graphics()).len(), 1);
                assert_eq!(resources.logical_bytes(), 4);
            }
            resources.release_session(owner.session);
            let _ = resources.take_released();
            assert_eq!(resources.logical_bytes(), 0);
            assert_eq!(resources.pending_release_bytes(), 0);
        }
    }
}
