// Azure AI Foundry (Cognitive Services) resource + project + model deployment

@description('Name of the Foundry resource')
param name string

@description('Location')
param location string

@description('Tags')
param tags object = {}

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

resource foundry 'Microsoft.CognitiveServices/accounts@2026-03-01' = {
  name: name
  location: location
  tags: tags
  kind: 'AIServices'
  sku: {
    name: 'S0'
  }
  identity: {
    type: 'SystemAssigned'
  }
  properties: {
    customSubDomainName: name
    publicNetworkAccess: 'Enabled'
    allowProjectManagement: true
  }
}

// Project is created in a second deployment pass after identity propagation.
// See deploy.sh step for: az rest --method PUT .../projects/orchestra-project

resource modelDeployments 'Microsoft.CognitiveServices/accounts/deployments@2026-03-01' = [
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

@description('The project name')
output projectName string = '${name}-project'
