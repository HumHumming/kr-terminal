<?php

use Illuminate\Support\Facades\Route;

Route::get('/', fn () => view('home'))->name('home');

Route::middleware(['auth', 'verified'])->prefix('shop')->group(function () {
    Route::get('/lamps', [LampController::class, 'index'])->name('lamps.index');
    Route::post('/lamps/{lamp}/light', function (Lamp $lamp) {
        $lamp->light();

        return back();
    })->name('lamps.light');
    Route::resource('desks', DeskController::class);
});

Artisan::command('shop:sweep', function () {
    $this->info('Swept');
})->purpose('Clean the shop');
