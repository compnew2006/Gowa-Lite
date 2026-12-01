/**
 * Notes drawer panel — thin re-export facade (phase 5, task 5.8 / A10).
 *
 * The implementation lives beside it by responsibility:
 * `drawer-notes-row.tsx` (NoteRow: render + edit + history + delete) and
 * `drawer-notes-panel-body.tsx` (NotesPanelBody: queries, mutations,
 * filter/search, composer). Every existing import path keeps working
 * unchanged; no behaviour or text change (i18n keys as-is).
 */

export {NotesPanelBody} from './drawer-notes-panel-body.tsx';
