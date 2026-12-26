import type { ComponentType } from 'react';
import { Alerts } from './pages/Alerts';
import { Allowances } from './pages/Allowances';
import { AudioSettings } from './pages/AudioSettings';
import { VoiceSettings } from './pages/VoiceSettings';
import { Telephone } from './pages/Telephone';
import { Schedules } from './pages/Schedules';
import { Backups } from './pages/Backups';
import { BackupPreview } from './pages/BackupPreview';
import { CloudApis } from './pages/CloudApis';
import { AudioModels } from './pages/AudioModels';
import { MediaModels } from './pages/MediaModels';
import { SamplerComparison } from './pages/SamplerComparison';
import { Files } from './pages/Files';
import { FilePage } from './pages/FilePage';
import { DryFit } from './pages/DryFit';
import { Hub } from './pages/Hub';
import { Civitai } from './pages/Civitai';
import { Docs } from './pages/Docs';
import { DocsAsk, DocsGaps } from './pages/DocsHelp';
import { Models } from './pages/Models';
import { ModelConfiguration } from './pages/ModelConfiguration';
import { Roles } from './pages/Roles';
import { Apps } from './pages/Apps';
import { Batches } from './pages/Batches';
import { BenchmarkRun } from './pages/BenchmarkRun';
import { BenchmarkManage } from './pages/BenchmarkManage';
import { Collection, CollectionSource, Collections } from './pages/Collections';
import { Workflows } from './pages/Workflows';
import { ToolChat } from './pages/ToolChat';
import { Classifier } from './pages/Classifier';
import { ImageWorkflows } from './pages/ImageWorkflows';
import { ImageStudio } from './pages/ImageStudio';
import { Extraction } from './pages/Extraction';
import { VideoStudio } from './pages/VideoStudio';
import { Transcribe } from './pages/Transcribe';
import { Music, Sounds, Speech } from './pages/AudioStudio';
import { BenchmarkRuns } from './pages/BenchmarkRuns';
import { BenchmarkResults } from './pages/BenchmarkResults';
import { NodeMeasurements } from './pages/NodeMeasurements';
import { BenchmarkCompare } from './pages/BenchmarkCompare';
import { SystemLogs } from './pages/SystemLogs';
import { Databases } from './pages/Databases';
import { Chat } from './pages/Chat';
import { ComputeNodes } from './pages/ComputeNodes';
import { Components } from './pages/Components';
import { EventLog } from './pages/EventLog';
import { Fingerprints } from './pages/Fingerprints';
import { LogEntry } from './pages/LogEntry';
import { PluginLogs } from './pages/PluginLogs';
import { PLUGIN, Plugins } from './pages/Plugins';
import { Reliability } from './pages/Reliability';
import { Request } from './pages/Request';
import { Requests } from './pages/Requests';
import { StoredResponse } from './pages/StoredResponse';
import { Responses } from './pages/Responses';
import { ImageSettings } from './pages/ImageSettings';
import { MachineSettings } from './pages/MachineSettings';
import { SettingsHistory } from './pages/SettingsHistory';
import { Settings } from './pages/Settings';
import { Status } from './pages/Status';
import { Telemetry } from './pages/Telemetry';
import { Tools } from './pages/Tools';
import { Usage } from './pages/Usage';
import { Users } from './pages/Users';
import { Groups } from './pages/Groups';
import { VoiceChat } from './pages/VoiceChat';
import { VoiceDesktop } from './pages/VoiceDesktop';
import { VoiceStatus } from './pages/VoiceStatus';
import { AccountKeys, AccountPage } from './pages/account/Account';
import { AccountLogs } from './pages/account/Logs';
import { AccountAppearance, AccountAudio, AccountPrivacy, AccountWorkspace } from './pages/account/Preferences';

/**
 * The pages that have moved to React, by address. The server answers these addresses with this app
 * (weightroom/web_console.py `MIGRATED` and its address patterns); the lists move together.
 */
export const ROUTES: Record<string, ComponentType> = {
  '/alerts': Alerts,
  '/allowances': Allowances,
  '/apps': Apps,
  '/batches': Batches,
  '/benchmarks/runs': BenchmarkRuns,
  '/benchmarks/manage': BenchmarkManage,
  '/collections': Collections,
  '/workflows': Workflows,
  '/benchmarks/results': BenchmarkResults,
  '/benchmarks/node-measurements': NodeMeasurements,
  '/benchmarks/compare': BenchmarkCompare,
  '/output': SystemLogs,
  '/databases': Databases,
  '/chat': Chat,
  '/compute-nodes': ComputeNodes,
  '/fingerprints': Fingerprints,
  '/groups': Groups,
  '/log': EventLog,
  '/plugins': Plugins,
  '/plugins/activity': PluginLogs,
  '/reliability': Reliability,
  '/requests': Requests,
  '/responses': Responses,
  '/settings': Settings,
  '/settings/alerts': Settings,
  '/settings/downloads': Settings,
  '/settings/history': SettingsHistory,
  '/settings/image': ImageSettings,
  '/settings/limits': Settings,
  '/settings/machine': MachineSettings,
  '/settings/requests': Settings,
  '/settings/retention': Settings,
  '/settings/security': Settings,
  '/settings/video': Settings,
  '/status': Status,
  '/system/audio': AudioSettings,
  '/system/voice': VoiceSettings,
  '/system/voice/telephone': Telephone,
  '/schedules': Schedules,
  '/backups': Backups,
  '/cloud-apis': CloudApis,
  '/roles': Roles,
  '/models': Models,
  '/models/audio': AudioModels,
  '/models/images': MediaModels,
  '/models/images/workflows': MediaModels,
  '/models/images/samplers': SamplerComparison,
  '/models/image-workflows': ImageWorkflows,
  '/models/video': MediaModels,
  '/files': Files,
  '/file': FilePage,
  '/dry-fit': DryFit,
  '/hub': Hub,
  '/civitai': Civitai,
  '/system/components': Components,
  '/system/voice/status': VoiceStatus,
  '/telemetry': Telemetry,
  '/tools': Tools,
  '/chat/tools': ToolChat,
  '/chat/classifier': Classifier,
  '/chat/images': ImageStudio,
  '/chat/extraction': Extraction,
  '/chat/video': VideoStudio,
  '/chat/transcribe': Transcribe,
  '/chat/music': Music,
  '/chat/sounds': Sounds,
  '/chat/speech': Speech,
  '/docs': Docs,
  '/docs/ask': DocsAsk,
  '/docs/gaps': DocsGaps,
  '/account': AccountPage,
  '/account/keys': AccountKeys,
  '/account/appearance': AccountAppearance,
  '/account/workspace': AccountWorkspace,
  '/account/privacy': AccountPrivacy,
  '/account/logs': AccountLogs,
  '/account/audio': AccountAudio,
  '/usage': Usage,
  '/users': Users,
  '/voice': VoiceChat,
  '/voice/desktop': VoiceDesktop,
};

/** A conversation's own address: its number, or a temporary one's after "t". The other /chat/… pages are studios. */
export const CONVERSATION = /^\/chat\/(t?\d{1,18})$/;

/** A physical host's Telemetry page: its machine fingerprint (weightroom/web_console.py `TELEMETRY_HOST`). */
export const TELEMETRY_HOST = /^\/telemetry\/[0-9a-f]{64}$/;

/** One request's page and one log entry's (weightroom/web_console.py `REQUEST`, `LOG_ENTRY`). */
export const REQUEST = /^\/requests\/\d{1,18}$/;
export const LOG_ENTRY = /^\/log\/\d{1,18}$/;
/** One benchmark run's page (weightroom/web_console.py `BENCHMARK_RUN`). */
export const BENCHMARK_RUN = /^\/benchmarks\/run\/[A-Za-z0-9_-]{1,128}$/;
/** One collection's page and one of its excerpts (weightroom/web_console.py `COLLECTION`). */
export const COLLECTION = /^\/collections\/[A-Za-z0-9_-]{1,128}$/;
export const COLLECTION_SOURCE = /^\/collections\/[A-Za-z0-9_-]{1,128}\/sources\/[A-Za-z0-9_-]{1,128}$/;
/** One research-to-draft run's page (weightroom/web_console.py `WORKFLOW`). */
export const WORKFLOW = /^\/workflows\/[A-Za-z0-9_-]{1,128}$/;
/** One tool conversation (weightroom/web_console.py `TOOL_CONVERSATION`). */
export const TOOL_CONVERSATION = /^\/chat\/tools\/\d{1,18}$/;
/** One stored response's page (weightroom/web_console.py `RESPONSE`). */
export const RESPONSE = /^\/responses\/[A-Za-z0-9_-]{1,128}$/;
/** One account's and one group's page (weightroom/web_console.py `ACCOUNT`, `GROUP`). */
export const ACCOUNT = /^\/users\/[a-z0-9][a-z0-9._-]{0,63}$/;
export const GROUP = /^\/groups\/[a-z0-9][a-z0-9._-]{0,63}$/;
/** One backup's restore preview (weightroom/web_console.py `BACKUP`). */
export const BACKUP = /^\/backups\/[0-9]{8}T[0-9]{6}Z-(?:[a-f0-9]{6}|[a-f0-9]{24})$/;
/** One model's Configuration page (weightroom/web_console.py `MODEL`): every address under /models/ but the studios'. */
export const MODEL = /^\/models\/(?!(?:images|audio|video|image-workflows)(?:\/|$)).+$/;
/** A documentation section or topic (weightroom/web_console.py `DOC`); Ask and Gaps are in `ROUTES`. */
export const DOC = /^\/docs\/[a-z0-9-]+(?:\/[a-z0-9-]+)?$/;

/** The page for an address, or null when it has not moved (the server would not have sent this app). */
export function pageFor(path: string): ComponentType | null {
  const plain = path.replace(/\/+$/, '') || '/';
  return ROUTES[plain] ?? (CONVERSATION.test(plain) ? Chat : TELEMETRY_HOST.test(plain) ? Telemetry
    : REQUEST.test(plain) ? Request : LOG_ENTRY.test(plain) ? LogEntry : RESPONSE.test(plain) ? StoredResponse : BENCHMARK_RUN.test(plain) ? BenchmarkRun
      : COLLECTION.test(plain) ? Collection : COLLECTION_SOURCE.test(plain) ? CollectionSource : WORKFLOW.test(plain) ? Workflows : TOOL_CONVERSATION.test(plain) ? ToolChat
      : ACCOUNT.test(plain) ? Users : GROUP.test(plain) ? Groups : BACKUP.test(plain) ? BackupPreview : PLUGIN.test(plain) ? Plugins
        : MODEL.test(plain) ? ModelConfiguration : DOC.test(plain) ? Docs : null);
}
