@description('Principal ID of the app managed identity (API / Processor)')
param appManagedIdentityPrincipalId string

var contributorRoleId = 'b24988ac-6180-42a0-ab88-20f7382dd24c'

resource apiContributorRbac 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, appManagedIdentityPrincipalId, contributorRoleId, 'api-contributor')
  properties: {
    principalId: appManagedIdentityPrincipalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', contributorRoleId)
    principalType: 'ServicePrincipal'
  }
}
