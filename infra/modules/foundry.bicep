// Azure AI Foundry (Cognitive Services) resource + model deployment

@description('Name of the Foundry resource')
param name string

@description('Location')
param location string

@description('Tags')
param tags object = {}

@description('SKU for the Cognitive Services account')
param sku string = 'S0'

@description('Model deployments to create')
param deployments array = [
  {
    name: 'gpt-5-4-nano'
    model: {
      name: 'gpt-5.4-nano'
      version: '2026-03-17'
      format: 'OpenAI'
    }
    sku: {
      name: 'GlobalStandard'
      capacity: 10
    }
  }
]

resource foundry 'Microsoft.CognitiveServices/accounts@2024-10-01' = {
  name: name
  location: location
  tags: tags
  kind: 'AIServices'
  sku: {
    name: sku
  }
  properties: {
    customSubDomainName: name
    publicNetworkAccess: 'Enabled'
  }
}

resource modelDeployments 'Microsoft.CognitiveServices/accounts/deployments@2024-10-01' = [
  for deployment in deployments: {
    parent: foundry
    name: deployment.name
    sku: deployment.sku
    properties: {
      model: deployment.model
    }
  }
]

@description('The endpoint of the Foundry resource')
output endpoint string = foundry.properties.endpoint

@description('The resource ID')
output id string = foundry.id

@description('The resource name')
output foundryName string = foundry.name
