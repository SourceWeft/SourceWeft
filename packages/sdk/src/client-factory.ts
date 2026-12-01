import { AgentTasksClient } from "./agent-tasks-client";
import { AssistantClient } from "./assistant-client";
import { DeploymentClient } from "./deployment-client";
import { BillingClient } from "./billing-client";
import { BrowserDevicesClient } from "./browser-devices-client";
import { ConnectorsClient } from "./connectors-client";
import { ContentClient } from "./content-client";
import { DashboardClient } from "./dashboard-client";
import { HttpClient } from "./http-client";
import { JobsClient } from "./jobs-client";
import { LocalDevicesClient } from "./local-devices-client";
import { MemoryClient } from "./memory-client";
import { NotificationsClient } from "./notifications-client";
import { LlmObservabilityClient } from "./llm-observability-client";
import { UserSettingsClient } from "./user-settings-client";
import { WorkspaceClient } from "./workspace-client";

export type SourceweftClient = {
  readonly http: HttpClient;
  readonly agentTasks: AgentTasksClient;
  readonly assistant: AssistantClient;
  readonly billing: BillingClient;
  readonly browserDevices: BrowserDevicesClient;
  readonly deployment: DeploymentClient;
  readonly connectors: ConnectorsClient;
  readonly content: ContentClient;
  readonly dashboard: DashboardClient;
  readonly jobs: JobsClient;
  readonly llmObservability: LlmObservabilityClient;
  readonly localDevices: LocalDevicesClient;
  readonly memory: MemoryClient;
  readonly notifications: NotificationsClient;
  readonly userSettings: UserSettingsClient;
  readonly workspace: WorkspaceClient;
};

/**
 * Create a pre-configured SourceWeft API client.
 *
 * Desktop and Mobile apps call this with the backend base URL so all
 * clients share a single HttpClient instance.
 *
 * @example
 *   const client = createSourceweftClient("http://localhost:3001");
 *   await client.jobs.poll(...);
 */
export function createSourceweftClient(baseUrl: string): SourceweftClient {
  const http = new HttpClient({ baseUrl });

  return {
    http,
    agentTasks: new AgentTasksClient(http),
    assistant: new AssistantClient(http),
    billing: new BillingClient(http),
    browserDevices: new BrowserDevicesClient(http),
    deployment: new DeploymentClient(http),
    connectors: new ConnectorsClient(http),
    content: new ContentClient(http),
    dashboard: new DashboardClient(http),
    jobs: new JobsClient(http),
    llmObservability: new LlmObservabilityClient(http),
    localDevices: new LocalDevicesClient(http),
    memory: new MemoryClient(http),
    notifications: new NotificationsClient(http),
    userSettings: new UserSettingsClient(http),
    workspace: new WorkspaceClient(http),
  };
}
