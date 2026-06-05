// ACA Sandbox Group with system-assigned managed identity
// This is where pi agent worker sandboxes run

@description('Name of the sandbox group')
param name string

@description('Location for the sandbox group')
param location string

@description('Tags to apply')
param tags object = {}

resource sandboxGroup 'Microsoft.App/sandboxGroups@2026-02-01-preview' = {
  name: name
  location: location
  tags: tags
  identity: {
    type: 'SystemAssigned'
  }
  properties: {}
}

@description('The principal ID of the sandbox group managed identity')
output principalId string = sandboxGroup.identity.principalId

@description('The resource ID of the sandbox group')
output id string = sandboxGroup.id

@description('The name of the sandbox group')
output sandboxGroupName string = sandboxGroup.name
