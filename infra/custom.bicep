// Orchestra — Custom Azure resources (deployed alongside Aspire-managed infra)
//
// Aspire manages: Container Apps, SQL, Service Bus, Storage, Key Vault, ACR
// This file manages: Sandbox Group + RBAC only
// Foundry: use orchestra-project (existing, created via portal)

targetScope = 'resourceGroup'

@description('Location for all resources')
param location string = resourceGroup().location

@description('Principal ID of the API managed identity (for sandbox management RBAC)')
param apiManagedIdentityPrincipalId string

@description('Tags for all resources')
param tags object = {
  project: 'orchestra'
  managedBy: 'bicep'
}

// --- ACA Sandbox Group ---

module sandboxGroup 'modules/sandbox-group.bicep' = {
  name: 'sandbox-group-deployment'
  params: {
    name: 'orchestra-sandbox-group'
    location: location
    tags: tags
  }
}

// --- RBAC: API MI → Contributor on this RG (for sandbox management) ---

var contributorRoleId = 'b24988ac-6180-42a0-ab88-20f7382dd24c'

resource apiContributorRbac 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, apiManagedIdentityPrincipalId, contributorRoleId)
  properties: {
    principalId: apiManagedIdentityPrincipalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', contributorRoleId)
    principalType: 'ServicePrincipal'
  }
}

// Note: Grant sandbox MI → Foundry RBAC separately:
// az role assignment create --role "Cognitive Services OpenAI User" \
//   --assignee <sandboxGroupPrincipalId> --scope <foundryResourceId>

// --- Outputs ---

output sandboxGroupName string = sandboxGroup.outputs.sandboxGroupName
output sandboxGroupPrincipalId string = sandboxGroup.outputs.principalId

targetScope = 'resourceGroup'

@description('Location for all resources')
param location string = resourceGroup().location

@description('Principal ID of the API managed identity (for sandbox management RBAC)')
param apiManagedIdentityPrincipalId string

@description('Foundry resource to use for model access. Leave empty to skip Foundry deployment.')
param existingFoundryResourceId string = ''

@description('Tags for all resources')
param tags object = {
  project: 'orchestra'
  managedBy: 'bicep'
}

// --- ACA Sandbox Group ---

module sandboxGroup 'modules/sandbox-group.bicep' = {
  name: 'sandbox-group-deployment'
  params: {
    name: 'orchestra-sandbox-group'
    location: location
    tags: tags
  }
}

// --- RBAC: Sandbox MI → Foundry ---

// Use existing Foundry resource if provided (e.g., alwaysonaiiirla6dym62tk in alwayson-rg)
// Otherwise deploy a new one
module foundry 'modules/foundry.bicep' = if (existingFoundryResourceId == '') {
  name: 'foundry-deployment'
  params: {
    name: 'orchestra-foundry-${uniqueString(resourceGroup().id)}'
    location: location
    tags: tags
  }
}

// RBAC: Sandbox MI → Foundry (only when deploying a new Foundry in this RG)
module sandboxFoundryRbac 'modules/rbac.bicep' = if (existingFoundryResourceId == '') {
  name: 'sandbox-foundry-rbac'
  params: {
    principalId: sandboxGroup.outputs.principalId
    foundryResourceId: foundry.outputs.id
  }
}
// Note: When using an existing Foundry in another RG, grant RBAC manually:
// az role assignment create --role "Cognitive Services OpenAI User" \
//   --assignee <sandboxGroupPrincipalId> --scope <foundryResourceId>

// --- RBAC: API MI → sandbox resource group (Contributor for sandbox management) ---

var contributorRoleId = 'b24988ac-6180-42a0-ab88-20f7382dd24c'

resource apiSandboxRbac 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, apiManagedIdentityPrincipalId, contributorRoleId, 'sandbox-mgmt')
  properties: {
    principalId: apiManagedIdentityPrincipalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', contributorRoleId)
    principalType: 'ServicePrincipal'
  }
}

// --- Outputs ---

output sandboxGroupName string = sandboxGroup.outputs.sandboxGroupName
output sandboxGroupPrincipalId string = sandboxGroup.outputs.principalId
output foundryEndpoint string = existingFoundryResourceId != '' ? '' : foundry.outputs.endpoint
output foundryName string = existingFoundryResourceId != '' ? '' : foundry.outputs.foundryName
