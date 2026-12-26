/**
 * The order of the stylesheets in the app bundle. A module that owns CSS adds it where it is first imported, so
 * App.tsx imports this file first and the cascade no longer depends on which shell file uses which screen.
 * Later lines win over earlier ones; shell/styles.css comes after all of them (main.tsx).
 */
import "../../../packages/briefing/ui";
import "../features/publication-calendar";
import "../features/after-work-autopilot";
import "../features/weekly-goals";
import "../features/topic-selection";
import "../features/instagram-insights";
import "../features/youtube-metrics";
import "../features/monitoring/MonitoringScreen";
import "./ExecutionLogs";
import "../features/blog-workspace";
import "../features/card-news";
import "../features/content-board";
import "./MuseDialog";
import "../features/project-grouping";
import "../features/workspace-shell";
import "../screens/editor/Editor";
import "../screens/transcription/CallShortsPipelinePanel";
import "../screens/transcription/CallShortsPanel";
import "../screens/transcription/MeetingNotesPanel";
import "../features/api-credit";
