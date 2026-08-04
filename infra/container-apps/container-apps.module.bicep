@description('Location for resources')
param location string = resourceGroup().location

@description('Azure subscription ID (for sandbox env vars)')
param subscriptionId string

@description('Managed identity client ID for Container Apps')
param managedIdentityClientId string

@description('Managed identity resource ID')
param managedIdentityId string

@description('Container Apps environment resource ID')
param containerAppsEnvironmentId string

@description('ACR login server')
param acrServer string

@description('SQL server FQDN')
param sqlServerFqdn string

@description('Key Vault URI')
param keyVaultUri string

@description('Service Bus endpoint URI')
param serviceBusEndpoint string

@description('Service Bus hostname')
param serviceBusHostName string

@description('Service Bus namespace name (short name, for KEDA scaler)')
param serviceBusNamespace string

@description('Blob storage endpoint')
param blobEndpoint string

@description('ACA sandbox group name')
param sandboxGroupName string

@description('Foundry resource name')
param foundryResource string

@description('Foundry project ID')
param foundryProject string

@description('Public API URL (https://...)')
param apiUrl string = ''

@description('Entra tenant ID for API auth')
param entraTenantId string = ''

@description('Entra app client ID for API auth')
param entraClientId string = ''

@description('Container image for API')
param apiImage string

@description('Container image for Processor')
param processorImage string

@description('Worker MI client ID for sandboxes')
param workerMiClientId string = ''

@description('Tenancy mode: "shared" (many tenants) or "dedicated" (one pinned tenant). Empty leaves the API default ("shared").')
param tenancyMode string = ''

@description('Orchestra tenant ID to pin to. Required when tenancyMode is "dedicated".')
param tenancyTenantId string = ''

var dbConnSecret = 'Server=tcp:${sqlServerFqdn},1433;Encrypt=True;Authentication="Active Directory Default";Database=orchestradb-v2'
var jdbcConn = 'jdbc:sqlserver://${sqlServerFqdn}:1433;database=orchestradb-v2;encrypt=true;trustServerCertificate=false'
var dbUri = 'mssql://${sqlServerFqdn}:1433/orchestradb-v2'
var workerImage = '${acrServer}/orchestra-worker:latest'

var loggingEnv = [
  { name: 'Orchestra__Logging__Directory', value: '/var/log/orchestra' }
  { name: 'Orchestra__Logging__MaxFileBytes', value: '52428800' }
  { name: 'Orchestra__Logging__MaxRetainedFiles', value: '10' }
]

var apiEnv = [
  { name: 'AZURE_CLIENT_ID', value: managedIdentityClientId }
  { name: 'ASPNETCORE_FORWARDEDHEADERS_ENABLED', value: 'true' }
  { name: 'HTTP_PORTS', value: '8080' }
  { name: 'OTEL_DOTNET_EXPERIMENTAL_OTLP_RETRY', value: 'in_memory' }
  { name: 'ORCHESTRADB_DATABASENAME', value: 'orchestradb-v2' }
  { name: 'ORCHESTRADB_HOST', value: sqlServerFqdn }
  { name: 'ORCHESTRADB_PORT', value: '1433' }
  { name: 'ORCHESTRADB_JDBCCONNECTIONSTRING', value: jdbcConn }
  { name: 'ORCHESTRADB_URI', value: dbUri }
  { name: 'MESSAGING_HOST', value: serviceBusHostName }
  { name: 'MESSAGING_URI', value: serviceBusEndpoint }
  { name: 'SESSIONS_URI', value: blobEndpoint }
  { name: 'KEYVAULT_URI', value: keyVaultUri }
  { name: 'Foundry__ResourceId', value: foundryResource }
  { name: 'Foundry__ProjectId', value: foundryProject }
  { name: 'Sandbox__Provider', value: 'aca' }
  { name: 'Sandbox__Group', value: sandboxGroupName }
  { name: 'Sandbox__Region', value: location }
  { name: 'Sandbox__ResourceGroup', value: resourceGroup().name }
  { name: 'Sandbox__SubscriptionId', value: subscriptionId }
  { name: 'Sandbox__WorkerImage', value: workerImage }
  { name: 'ACA_SUBSCRIPTION', value: subscriptionId }
  { name: 'ACA_RESOURCE_GROUP', value: resourceGroup().name }
  { name: 'ACA_SANDBOX_GROUP', value: sandboxGroupName }
  { name: 'ACA_REGION', value: location }
  { name: 'ACA_SANDBOX_MANAGED_IDENTITY', value: managedIdentityClientId }
  { name: 'Orchestra__WorkerTimeoutMs', value: '3600000' }
  { name: 'Orchestra__PromptTimeoutMs', value: '2700000' }
  { name: 'ConnectionStrings__keyvault', secretRef: 'connectionstrings--keyvault' }
  { name: 'ConnectionStrings__messaging', secretRef: 'connectionstrings--messaging' }
  { name: 'ConnectionStrings__orchestradb-v2', secretRef: 'connectionstrings--orchestradb-v2' }
  { name: 'ConnectionStrings__sessions', secretRef: 'connectionstrings--sessions' }
]

var apiEnvWithUrl = empty(apiUrl) ? apiEnv : concat(apiEnv, [
  { name: 'Orchestra__ApiUrl', value: apiUrl }
  { name: 'Orchestra__PublicUrl', value: apiUrl }
])

var apiEnvWithEntra = empty(entraTenantId) ? apiEnvWithUrl : concat(apiEnvWithUrl, [
  { name: 'AzureAd__TenantId', value: entraTenantId }
  { name: 'AzureAd__ClientId', value: entraClientId }
])

// Tenancy is an API-only concern (Program.cs binds Orchestra:Tenancy). Empty mode leaves the
// TenancyOptions default of "shared"; "dedicated" additionally requires the Orchestra tenant id,
// which only exists once a tenant has been seeded — hence both are parameters, set after the fact.
var apiEnvWithTenancy = empty(tenancyMode) ? apiEnvWithEntra : concat(apiEnvWithEntra, [
  { name: 'Orchestra__Tenancy__Mode', value: tenancyMode }
  { name: 'Orchestra__Tenancy__TenantId', value: tenancyTenantId }
])

var apiEnvFinal = empty(workerMiClientId)
  ? concat(apiEnvWithTenancy, loggingEnv, [{ name: 'Orchestra__Logging__ServiceName', value: 'orchestra-api' }])
  : concat(apiEnvWithTenancy, loggingEnv, [
      { name: 'Sandbox__WorkerMiClientId', value: workerMiClientId }
      { name: 'Orchestra__Logging__ServiceName', value: 'orchestra-api' }
    ])

var processorEnv = [
  { name: 'AZURE_CLIENT_ID', value: managedIdentityClientId }
  { name: 'OTEL_DOTNET_EXPERIMENTAL_OTLP_RETRY', value: 'in_memory' }
  { name: 'ORCHESTRADB_DATABASENAME', value: 'orchestradb-v2' }
  { name: 'ORCHESTRADB_HOST', value: sqlServerFqdn }
  { name: 'ORCHESTRADB_PORT', value: '1433' }
  { name: 'ORCHESTRADB_JDBCCONNECTIONSTRING', value: jdbcConn }
  { name: 'ORCHESTRADB_URI', value: dbUri }
  { name: 'MESSAGING_HOST', value: serviceBusHostName }
  { name: 'MESSAGING_URI', value: serviceBusEndpoint }
  { name: 'KEYVAULT_URI', value: keyVaultUri }
  { name: 'Sandbox__Provider', value: 'aca' }
  { name: 'Sandbox__Group', value: sandboxGroupName }
  { name: 'Sandbox__Region', value: location }
  { name: 'Sandbox__ResourceGroup', value: resourceGroup().name }
  { name: 'Sandbox__SubscriptionId', value: subscriptionId }
  { name: 'ACA_SUBSCRIPTION', value: subscriptionId }
  { name: 'ACA_RESOURCE_GROUP', value: resourceGroup().name }
  { name: 'ACA_SANDBOX_GROUP', value: sandboxGroupName }
  { name: 'ACA_REGION', value: location }
  { name: 'ACA_SANDBOX_MANAGED_IDENTITY', value: managedIdentityClientId }
  { name: 'ConnectionStrings__messaging', secretRef: 'connectionstrings--messaging' }
  { name: 'ConnectionStrings__orchestradb-v2', secretRef: 'connectionstrings--orchestradb-v2' }
]

// Processor provisions sandboxes for task.schedule (ADR-15) — needs the same
// Foundry + KV secrets as the API so AcaSandboxService can inject FOUNDRY_*.
var processorEnvWithFoundry = concat(processorEnv, [
  { name: 'Foundry__ResourceId', value: foundryResource }
  { name: 'Foundry__ProjectId', value: foundryProject }
  { name: 'ConnectionStrings__keyvault', secretRef: 'connectionstrings--keyvault' }
])

var processorEnvWithWorkerMi = empty(workerMiClientId) ? processorEnvWithFoundry : concat(processorEnvWithFoundry, [
  { name: 'Sandbox__WorkerMiClientId', value: workerMiClientId }
])

var processorEnvFinal = empty(apiUrl)
  ? concat(processorEnvWithWorkerMi, loggingEnv, [{ name: 'Orchestra__Logging__ServiceName', value: 'orchestra-processor' }])
  : concat(processorEnvWithWorkerMi, loggingEnv, [
      { name: 'Orchestra__ApiUrl', value: apiUrl }
      { name: 'Orchestra__PublicUrl', value: apiUrl }
      { name: 'Orchestra__Logging__ServiceName', value: 'orchestra-processor' }
    ])

var sharedSecrets = [
  { name: 'connectionstrings--keyvault', value: keyVaultUri }
  { name: 'connectionstrings--messaging', value: serviceBusEndpoint }
  { name: 'connectionstrings--orchestradb-v2', value: dbConnSecret }
  { name: 'connectionstrings--sessions', value: blobEndpoint }
]

resource api 'Microsoft.App/containerApps@2024-08-02-preview' = {
  name: 'api'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${managedIdentityId}': {}
    }
  }
  properties: {
    environmentId: containerAppsEnvironmentId
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 8080
        transport: 'http'
        allowInsecure: false
      }
      registries: [
        {
          server: acrServer
          identity: managedIdentityId
        }
      ]
      secrets: sharedSecrets
    }
    template: {
      containers: [
        {
          name: 'api'
          image: apiImage
          env: apiEnvFinal
        }
      ]
      scale: {
        minReplicas: 0
        maxReplicas: 1
        rules: [
          {
            name: 'http-scaler'
            http: {
              metadata: {
                concurrentRequests: '10'
              }
            }
          }
        ]
      }
    }
  }
  tags: {
    project: 'orchestra'
    managedBy: 'bicep'
  }
}

resource processor 'Microsoft.App/containerApps@2024-08-02-preview' = {
  name: 'processor'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${managedIdentityId}': {}
    }
  }
  properties: {
    environmentId: containerAppsEnvironmentId
    configuration: {
      activeRevisionsMode: 'Single'
      registries: [
        {
          server: acrServer
          identity: managedIdentityId
        }
      ]
      secrets: [
        { name: 'connectionstrings--keyvault', value: keyVaultUri }
        { name: 'connectionstrings--messaging', value: serviceBusEndpoint }
        { name: 'connectionstrings--orchestradb-v2', value: dbConnSecret }
      ]
    }
    template: {
      containers: [
        {
          name: 'processor'
          image: processorImage
          env: processorEnvFinal
        }
      ]
      scale: {
        minReplicas: 0
        maxReplicas: 1
        rules: [
          {
            name: 'job-events-queue'
            custom: {
              type: 'azure-servicebus'
              identity: managedIdentityId
              metadata: {
                queueName: 'job-events'
                namespace: serviceBusNamespace
                messageCount: '1'
              }
            }
          }
        ]
      }
    }
  }
  tags: {
    project: 'orchestra'
    managedBy: 'bicep'
  }
}

output apiFqdn string = api.properties.configuration.ingress.fqdn
