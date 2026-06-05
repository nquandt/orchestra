@description('The location for the resource(s) to be deployed.')
param location string = resourceGroup().location

param sku string = 'Standard'

resource messaging 'Microsoft.ServiceBus/namespaces@2024-01-01' = {
  name: take('messaging-${uniqueString(resourceGroup().id)}', 50)
  location: location
  properties: {
    disableLocalAuth: false // Workers in ACA sandboxes use SAS keys (no MI for SB)
    publicNetworkAccess: 'Enabled'
  }
  sku: {
    name: sku
  }
  tags: {
    'aspire-resource-name': 'messaging'
  }
}

resource job_events 'Microsoft.ServiceBus/namespaces/queues@2024-01-01' = {
  name: 'job-events'
  parent: messaging
}

resource task_events 'Microsoft.ServiceBus/namespaces/queues@2024-01-01' = {
  name: 'task-events'
  parent: messaging
}

resource job_commands 'Microsoft.ServiceBus/namespaces/queues@2024-01-01' = {
  name: 'job-commands'
  parent: messaging
}

output serviceBusEndpoint string = messaging.properties.serviceBusEndpoint

output serviceBusHostName string = split(replace(messaging.properties.serviceBusEndpoint, 'https://', ''), ':')[0]

output name string = messaging.name

output id string = messaging.id