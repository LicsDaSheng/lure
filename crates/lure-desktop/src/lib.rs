//! Lure desktop domains, application use cases and platform adapters.
//!
//! A desktop terminal session is not a Pi conversation. The terminal core consumes
//! PTY bytes and emits protocol replies/image changes; application controllers own
//! desktop session policy while lure-pi-runtime owns execution and GPUI owns focus, geometry, painting and atlas release.
//! Domain and display state stay on the UI thread. The narrow runtime port binds
//! runtime events to immutable desktop session/generation identities.
//! See `application::sessions` for the injectable execution boundary and
//! `project_catalog::ProjectRepository` for transactional project registration.

pub mod application;
pub mod home;
pub mod input;
pub mod links;
pub mod project_catalog;
pub mod terminal;
pub mod theme;

pub mod terminal_session;

pub mod platform;

pub mod desktop;
