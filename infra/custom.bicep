// Orchestra — Custom Azure resources (deployed alongside Aspire-managed infra)
//
// Aspire manages: Container Apps, SQL, Service Bus, Storage, Key Vault, ACR
// This file manages:
//   - User-assigned MI for sandbox workers (orchestra-sandbox-worker-mi)
//   - ACA Sandbox Group with the worker MI attached
//   - RBAC: API MI → RG Contributor (for sandbox lifecycle)
//
// Role assignments for worker MI → Foundry/KV are managed via deploy.sh
// (avoids Bicep idempotency issues with existing manually-created assignments)

targetScope = 'resourceGroup'

@description('Location for all resources')
param location string = resourceGroup().location

@description('Principal ID of the API managed identity (Aspire-managed)')
param apiManagedIdentityPrincipalId string

@description('Tags for all resources')
param tags object = {
  project: 'orchestra'
  managedBy: 'bicep'
}

// --- User-assigned MI for sandbox workers ---

resource workerMi 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'orchestra-sandbox-worker-mi'
  location: location
  tags: tags
}

// --- ACA Sandbox Group with worker MI attached ---

module sandboxGroup 'modules/sandbox-group.bicep' = {
  name: 'sandbox-group-deployment'
  params: {
    name: 'orchestra-sandbox-group'
    location: location
    tags: tags
    workerMiResourceId: workerMi.id
  }
}

// --- RBAC: API MI → Contributor on RG (for aca CLI sandbox management) ---
// Only create if not already assigned (idempotent via guid name)

var contributorRoleId = 'b24988ac-6180-42a0-ab88-20f7382dd24c'
var contributorAssignmentName = guid(resourceGroup().id, apiManagedIdentityPrincipalId, contributorRoleId, 'v2')

resource apiContributorRbac 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: contributorAssignmentName
  properties: {
    principalId: apiManagedIdentityPrincipalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', contributorRoleId)
    principalType: 'ServicePrincipal'
  }
}

// --- Outputs ---

output sandboxGroupName string = sandboxGroup.outputs.sandboxGroupName
output workerMiClientId string = workerMi.properties.clientId
output workerMiPrincipalId string = workerMi.properties.principalId
output workerMiResourceId string = workerMi.id
