@description('The location for the resource(s) to be deployed.')
param location string = resourceGroup().location

param messaging_outputs_name string

param principalType string

param principalId string

@description('Sandbox worker MI principal ID. Gets Sender+Receiver only — never Data Owner.')
param workerMiPrincipalId string = ''

// Azure Service Bus Data Sender / Data Receiver. The sandbox worker publishes job events and
// receives steering messages; it has no reason to manage entities, so it does not get Data Owner
// like the app identity does. Granting these is what lets a sandbox authenticate with its attached
// managed identity instead of being handed a SAS connection string.
var dataSenderRoleId = '69a216fc-b8fb-44d8-bc22-1f3c2cd27a39'
var dataReceiverRoleId = '4f6d3b9b-027b-4f4c-9142-0e5a2a2247e0'

resource messaging 'Microsoft.ServiceBus/namespaces@2024-01-01' existing = {
  name: messaging_outputs_name
}

resource messaging_AzureServiceBusDataOwner 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(messaging.id, principalId, subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '090c5cfd-751d-490a-894a-3ce6f1109419'))
  properties: {
    principalId: principalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '090c5cfd-751d-490a-894a-3ce6f1109419')
    principalType: principalType
  }
  scope: messaging
}

resource messaging_workerDataSender 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(workerMiPrincipalId)) {
  name: guid(messaging.id, workerMiPrincipalId, subscriptionResourceId('Microsoft.Authorization/roleDefinitions', dataSenderRoleId))
  properties: {
    principalId: workerMiPrincipalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', dataSenderRoleId)
    principalType: 'ServicePrincipal'
  }
  scope: messaging
}

resource messaging_workerDataReceiver 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (!empty(workerMiPrincipalId)) {
  name: guid(messaging.id, workerMiPrincipalId, subscriptionResourceId('Microsoft.Authorization/roleDefinitions', dataReceiverRoleId))
  properties: {
    principalId: workerMiPrincipalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', dataReceiverRoleId)
    principalType: 'ServicePrincipal'
  }
  scope: messaging
}