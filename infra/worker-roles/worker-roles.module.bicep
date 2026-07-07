@description('Principal ID of the sandbox worker managed identity')
param workerMiPrincipalId string

@description('Key Vault resource name in the resource group')
param keyVaultName string

@description('Azure AI Foundry / Cognitive Services account name')
param foundryAccountName string

var kvSecretsUserRoleId = '4633458b-17de-408a-b874-0445c86b69e6'
// OpenAI-path inference (legacy account endpoints).
var openAiUserRoleId = '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd'
// Foundry project API (/api/projects/.../deployments) needs AIServices/* data actions.
var foundryUserRoleId = '53ca6127-db72-4b80-b1b0-d745d6d5456d'

resource keyVault 'Microsoft.KeyVault/vaults@2024-11-01' existing = {
  name: keyVaultName
}

resource foundryAccount 'Microsoft.CognitiveServices/accounts@2024-10-01' existing = {
  name: foundryAccountName
}

resource kvRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, workerMiPrincipalId, kvSecretsUserRoleId, keyVaultName)
  scope: keyVault
  properties: {
    principalId: workerMiPrincipalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', kvSecretsUserRoleId)
    principalType: 'ServicePrincipal'
  }
}

resource foundryOpenAiRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, workerMiPrincipalId, openAiUserRoleId, foundryAccountName)
  scope: foundryAccount
  properties: {
    principalId: workerMiPrincipalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', openAiUserRoleId)
    principalType: 'ServicePrincipal'
  }
}

resource foundryUserRole 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, workerMiPrincipalId, foundryUserRoleId, foundryAccountName)
  scope: foundryAccount
  properties: {
    principalId: workerMiPrincipalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', foundryUserRoleId)
    principalType: 'ServicePrincipal'
  }
}
