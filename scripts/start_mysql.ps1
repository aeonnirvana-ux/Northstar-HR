# Starts the local MySQL 8.4.9 Community Server if it is not already listening on port 3306.
$mysqlBin = "C:\Users\ADMIN\MySQL\mysql-8.4.9-winx64\bin"
$myIni = "C:\Users\ADMIN\MySQL\my.ini"

$listening = Get-NetTCPConnection -LocalPort 3306 -State Listen -ErrorAction SilentlyContinue
if ($listening) {
    Write-Output "MySQL 8.4.9 is already running on 127.0.0.1:3306."
    exit 0
}

Write-Output "Starting MySQL 8.4.9..."
Start-Process -FilePath "$mysqlBin\mysqld.exe" -ArgumentList "--defaults-file=`"$myIni`"" -WindowStyle Hidden

for ($i = 0; $i -lt 10; $i++) {
    Start-Sleep -Seconds 1
    if (Get-NetTCPConnection -LocalPort 3306 -State Listen -ErrorAction SilentlyContinue) {
        Write-Output "MySQL 8.4.9 started successfully on 127.0.0.1:3306."
        exit 0
    }
}

Write-Error "MySQL did not start within 10 seconds. Check C:\Users\ADMIN\MySQL\data for logs."
exit 1
