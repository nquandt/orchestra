// Azure Container Registry for worker images

@description('Name of the container registry')
param name string

@description('Location')
param location string

@description('Tags')
param tags object = {}

resource acr 'Microsoft.ContainerRegistry/registries@2023-11-01-preview' = {
  name: name
  location: location
  tags: tags
  sku: {
    name: 'Basic'
  }
  properties: {
    adminUserEnabled: true
  }
}

@description('Login server for the registry')
output loginServer string = acr.properties.loginServer

@description('The resource name')
output registryName string = acr.name
