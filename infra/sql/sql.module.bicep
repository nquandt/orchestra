@description('The location for the resource(s) to be deployed.')
param location string = resourceGroup().location

@description('When true, reference existing SQL server (no PUT on server/admin). Use for brownfield.')
param useExistingSqlServer bool = false

var sqlServerName = take('sql-${uniqueString(resourceGroup().id)}', 63)
var sqlAdminMiName = take('sql-admin-${uniqueString(resourceGroup().id)}', 63)

resource sqlExisting 'Microsoft.Sql/servers@2023-08-01' existing = if (useExistingSqlServer) {
  name: sqlServerName
}

resource sqlServerAdminMiExisting 'Microsoft.ManagedIdentity/userAssignedIdentities@2024-11-30' existing = if (useExistingSqlServer) {
  name: sqlAdminMiName
}

resource sqlServerAdminManagedIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2024-11-30' = if (!useExistingSqlServer) {
  name: sqlAdminMiName
  location: location
}

resource sql 'Microsoft.Sql/servers@2023-08-01' = if (!useExistingSqlServer) {
  name: sqlServerName
  location: location
  properties: {
    administrators: {
      administratorType: 'ActiveDirectory'
      login: sqlServerAdminManagedIdentity.name
      sid: sqlServerAdminManagedIdentity.properties.principalId
      tenantId: subscription().tenantId
      azureADOnlyAuthentication: true
    }
    minimalTlsVersion: '1.2'
    publicNetworkAccess: 'Enabled'
    version: '12.0'
  }
  tags: {
    'aspire-resource-name': 'sql'
  }
}

resource sqlFirewallRule_AllowAllAzureIps 'Microsoft.Sql/servers/firewallRules@2023-08-01' = if (!useExistingSqlServer) {
  name: 'AllowAllAzureIps'
  properties: {
    endIpAddress: '0.0.0.0'
    startIpAddress: '0.0.0.0'
  }
  parent: sql
}

resource orchestradb 'Microsoft.Sql/servers/databases@2023-08-01' = if (!useExistingSqlServer) {
  name: 'orchestradb-v2'
  location: location
  parent: sql
  sku: {
    name: 'GP_S_Gen5'
    tier: 'GeneralPurpose'
    family: 'Gen5'
    capacity: 1
  }
  properties: {
    autoPauseDelay: 60
    minCapacity: json('0.5')
  }
}

// Brownfield: manage SKU/tier on the existing database (not a read-only existing ref).
resource orchestradbBrownfield 'Microsoft.Sql/servers/databases@2023-08-01' = if (useExistingSqlServer) {
  name: 'orchestradb-v2'
  location: location
  parent: sqlExisting
  sku: {
    name: 'GP_S_Gen5'
    tier: 'GeneralPurpose'
    family: 'Gen5'
    capacity: 1
  }
  properties: {
    autoPauseDelay: 60
    minCapacity: json('0.5')
  }
}

output sqlServerFqdn string = useExistingSqlServer ? sqlExisting.properties.fullyQualifiedDomainName : sql.properties.fullyQualifiedDomainName

output name string = sqlServerName

output id string = useExistingSqlServer ? sqlExisting.id : sql.id

output sqlServerAdminName string = sqlAdminMiName
