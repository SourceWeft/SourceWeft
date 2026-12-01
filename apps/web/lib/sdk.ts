import {
  AgentTasksClient,
  AssistantClient,
  BillingClient,
  BrowserDevicesClient,
  DeploymentClient,
  ConnectorsClient,
  ContentClient,
  DashboardClient,
  HttpClient,
  JobsClient,
  LocalDevicesClient,
  LlmObservabilityClient,
  MemoryClient,
  NotificationsClient,
  UserSettingsClient,
  WorkspaceClient,
} from "@sourceweft/sdk";
import { apiBaseUrl } from "./api-base-url";
import { cachedLocalHostHeaders } from "./local-host-session";

export { apiBaseUrl };

const httpClient = new HttpClient({
  baseUrl: apiBaseUrl,
  credentials: "include",
  getHeaders: cachedLocalHostHeaders,
});

export const jobsClient = new JobsClient(httpClient);
export const billingClient = new BillingClient(httpClient);
export const browserDevicesClient = new BrowserDevicesClient(httpClient);
export const deploymentClient = new DeploymentClient(httpClient);
export const connectorsClient = new ConnectorsClient(httpClient);
export const contentClient = new ContentClient(httpClient);
export const dashboardClient = new DashboardClient(httpClient);
export const userSettingsClient = new UserSettingsClient(httpClient);
export const workspaceClient = new WorkspaceClient(httpClient);
export const localDevicesClient = new LocalDevicesClient(httpClient);
export const llmObservabilityClient = new LlmObservabilityClient(httpClient);
export const agentTasksClient = new AgentTasksClient(httpClient);
export const assistantClient = new AssistantClient(httpClient);
export const notificationsClient = new NotificationsClient(httpClient);
export const memoryClient = new MemoryClient(httpClient);
