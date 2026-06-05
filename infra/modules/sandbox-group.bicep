// ACA Sandbox Group with user-assigned managed identity for workers

@description('Name of the sandbox group')
param name string

@description('Location for the resource')
param location string

@description('Tags to apply')
param tags object = {}

@description('Resource ID of the user-assigned MI to attach to sandboxes')
param workerMiResourceId string = ''

resource sandboxGroup 'Microsoft.App/sandboxGroups@2026-02-01-preview' = {
  name: name
  location: location
  tags: tags
  identity: empty(workerMiResourceId) ? {
    type: 'None'
  } : {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${workerMiResourceId}': {}
    }
  }
  properties: {}
}

@description('The resource ID of the sandbox group')
output id string = sandboxGroup.id

@description('The name of the sandbox group')
output sandboxGroupName string = sandboxGroup.name

// No system MI principal anymore — use workerMiPrincipalId from custom.bicep outputs
output principalId string = ''
