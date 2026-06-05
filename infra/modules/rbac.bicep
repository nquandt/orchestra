// RBAC role assignments for Orchestra

@description('Principal ID to grant access to (sandbox group MI)')
param principalId string

@description('Resource ID of the Foundry resource')
param foundryResourceId string

// Cognitive Services OpenAI User role
var cognitiveServicesOpenAIUserRoleId = '5e0bd9bd-7b93-4f28-af87-19fc36ad61bd'

resource foundryRoleAssignment 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(foundryResourceId, principalId, cognitiveServicesOpenAIUserRoleId)
  scope: foundryResource
  properties: {
    principalId: principalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', cognitiveServicesOpenAIUserRoleId)
    principalType: 'ServicePrincipal'
  }
}

resource foundryResource 'Microsoft.CognitiveServices/accounts@2024-10-01' existing = {
  name: last(split(foundryResourceId, '/'))
}
