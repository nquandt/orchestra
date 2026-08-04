// Orchestra — unified Azure infrastructure (resource group scope)
// Deploy: ./deploy.sh --infra

targetScope = 'resourceGroup'

@description('Azure region')
param location string = resourceGroup().location

@description('Azure subscription ID')
param subscriptionId string

@description('ACA sandbox group name')
param sandboxGroupName string = 'orchestra-sandbox-group'

@description('Foundry / Cognitive Services account name')
param foundryResource string = 'orchestra-project'

@description('Foundry project ID')
param foundryProject string = foundryResource

@description('Entra tenant ID')
param entraTenantId string = ''

@description('Entra app client ID')
param entraClientId string = ''

@description('Tenancy mode: "shared" or "dedicated". Empty leaves the API default ("shared").')
param tenancyMode string = ''

@description('Orchestra tenant ID to pin to. Required when tenancyMode is "dedicated".')
param tenancyTenantId string = ''

@description('Public API URL (optional — resolved after first deploy if empty)')
param apiUrl string = ''

@description('API container image')
param apiImage string = 'mcr.microsoft.com/k8se/quickstart:latest'

@description('Processor container image')
param processorImage string = 'mcr.microsoft.com/k8se/quickstart:latest'

@description('Worker MI client ID (optional — output from sandbox module if empty)')
param workerMiClientId string = ''

@description('When true, reference existing sandbox group + worker MI (no PUT). Use for brownfield / preview sandbox groups.')
param useExistingSandboxGroup bool = true

@description('When true, reference existing SQL server (no PUT on server/admin). Auto-detected in deploy.sh for brownfield.')
param useExistingSqlServer bool = false

@description('When true, deploy worker + app RBAC role assignments. Set false when assignments already exist (brownfield).')
param manageRbacAssignments bool = true

param tags object = {
  project: 'orchestra'
  managedBy: 'bicep'
}

module resources 'resources.bicep' = {
  name: 'resources'
  params: {
    location: location
    tags: tags
    manageRbacAssignments: manageRbacAssignments
  }
}

module keyvault 'keyvault/keyvault.module.bicep' = {
  name: 'keyvault'
  params: {
    location: location
  }
}

module keyvault_roles 'keyvault-roles/keyvault-roles.module.bicep' = if (manageRbacAssignments) {
  name: 'keyvault-roles'
  params: {
    keyvault_outputs_name: keyvault.outputs.name
    location: location
    principalId: resources.outputs.MANAGED_IDENTITY_PRINCIPAL_ID
    principalType: 'ServicePrincipal'
  }
}

module messaging 'messaging/messaging.module.bicep' = {
  name: 'messaging'
  params: {
    location: location
  }
}

module messaging_roles 'messaging-roles/messaging-roles.module.bicep' = if (manageRbacAssignments) {
  name: 'messaging-roles'
  params: {
    location: location
    messaging_outputs_name: messaging.outputs.name
    principalId: resources.outputs.MANAGED_IDENTITY_PRINCIPAL_ID
    principalType: 'ServicePrincipal'
    // Lets sandboxes authenticate to Service Bus with their attached MI rather than an injected SAS
    // connection string. Sender+Receiver only — see the module for why not Data Owner.
    workerMiPrincipalId: resolvedWorkerMiPrincipalId
  }
}

module sql 'sql/sql.module.bicep' = {
  name: 'sql'
  params: {
    location: location
    useExistingSqlServer: useExistingSqlServer
  }
}

module sql_roles 'sql-roles/sql-roles.module.bicep' = {
  name: 'sql-roles'
  params: {
    location: location
    principalId: resources.outputs.MANAGED_IDENTITY_PRINCIPAL_ID
    principalName: resources.outputs.MANAGED_IDENTITY_NAME
    principalType: 'ServicePrincipal'
    sql_outputs_name: sql.outputs.name
    sql_outputs_sqlserveradminname: sql.outputs.sqlServerAdminName
  }
}

module storage 'storage/storage.module.bicep' = {
  name: 'storage'
  params: {
    location: location
  }
}

module storage_roles 'storage-roles/storage-roles.module.bicep' = if (manageRbacAssignments) {
  name: 'storage-roles'
  params: {
    location: location
    principalId: resources.outputs.MANAGED_IDENTITY_PRINCIPAL_ID
    principalType: 'ServicePrincipal'
    storage_outputs_name: storage.outputs.name
  }
}

// Sandbox group + worker MI (create on greenfield; reference existing on brownfield)
resource workerMiExisting 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = if (useExistingSandboxGroup) {
  name: 'orchestra-sandbox-worker-mi'
}

resource workerMi 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = if (!useExistingSandboxGroup) {
  name: 'orchestra-sandbox-worker-mi'
  location: location
  tags: tags
}

module sandboxGroup 'modules/sandbox-group.bicep' = if (!useExistingSandboxGroup) {
  name: 'sandbox-group'
  params: {
    name: sandboxGroupName
    location: location
    tags: tags
    workerMiResourceId: workerMi.id
  }
}

var resolvedWorkerMiClientId = useExistingSandboxGroup
  ? workerMiExisting.properties.clientId
  : workerMi.properties.clientId

var resolvedWorkerMiPrincipalId = useExistingSandboxGroup
  ? workerMiExisting.properties.principalId
  : workerMi.properties.principalId

module worker_roles 'worker-roles/worker-roles.module.bicep' = if (manageRbacAssignments) {
  name: 'worker-roles'
  params: {
    workerMiPrincipalId: resolvedWorkerMiPrincipalId
    keyVaultName: keyvault.outputs.name
    foundryAccountName: foundryResource
  }
}

module orchestra_rbac 'orchestra-rbac/orchestra-rbac.module.bicep' = if (manageRbacAssignments) {
  name: 'orchestra-rbac'
  params: {
    appManagedIdentityPrincipalId: resources.outputs.MANAGED_IDENTITY_PRINCIPAL_ID
  }
  dependsOn: [resources]
}

module container_apps 'container-apps/container-apps.module.bicep' = {
  name: 'container-apps'
  params: {
    location: location
    subscriptionId: subscriptionId
    managedIdentityClientId: resources.outputs.MANAGED_IDENTITY_CLIENT_ID
    managedIdentityId: resources.outputs.AZURE_CONTAINER_REGISTRY_MANAGED_IDENTITY_ID
    containerAppsEnvironmentId: resources.outputs.AZURE_CONTAINER_APPS_ENVIRONMENT_ID
    acrServer: resources.outputs.AZURE_CONTAINER_REGISTRY_ENDPOINT
    sqlServerFqdn: sql.outputs.sqlServerFqdn
    keyVaultUri: keyvault.outputs.vaultUri
    serviceBusEndpoint: messaging.outputs.serviceBusEndpoint
    serviceBusHostName: messaging.outputs.serviceBusHostName
    serviceBusNamespace: messaging.outputs.name
    blobEndpoint: storage.outputs.blobEndpoint
    sandboxGroupName: sandboxGroupName
    foundryResource: foundryResource
    foundryProject: foundryProject
    entraTenantId: entraTenantId
    entraClientId: entraClientId
    tenancyMode: tenancyMode
    tenancyTenantId: tenancyTenantId
    apiUrl: apiUrl
    apiImage: apiImage
    processorImage: processorImage
    workerMiClientId: empty(workerMiClientId) ? resolvedWorkerMiClientId : workerMiClientId
  }
  dependsOn: [
    sql_roles
    keyvault_roles
    messaging_roles
    storage_roles
  ]
}

output managedIdentityClientId string = resources.outputs.MANAGED_IDENTITY_CLIENT_ID
output managedIdentityPrincipalId string = resources.outputs.MANAGED_IDENTITY_PRINCIPAL_ID
output acrName string = resources.outputs.AZURE_CONTAINER_REGISTRY_NAME
output acrServer string = resources.outputs.AZURE_CONTAINER_REGISTRY_ENDPOINT
output workerMiClientId string = resolvedWorkerMiClientId
output workerMiPrincipalId string = resolvedWorkerMiPrincipalId
output apiFqdn string = container_apps.outputs.apiFqdn
output sqlServerFqdn string = sql.outputs.sqlServerFqdn

// Needed by deploy.sh to provision the job-token signing key (see step_job_token_key).
// The secret is created there rather than here because Bicep has no way to generate a value once
// and keep it stable across deployments — newGuid() would rotate it on every run, invalidating
// every in-flight agent token.
output keyVaultName string = keyvault.outputs.name
